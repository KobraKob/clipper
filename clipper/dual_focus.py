"""
Dual Focus Crop backend engine: validation, geometry parity with frontend canvas preview,
rotation-aware media probing, safe FFmpeg filter-graph assembly, and render execution.
"""

from __future__ import annotations

import json
import logging
import math
import pathlib
import re
import subprocess
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

from .config import Settings, settings as default_settings
from .cover import pick_cover_frame
from .reframe import build_encoder_args, resolve_encoder
from .retention import get_loudnorm_filter

logger = logging.getLogger(__name__)

DUAL_FOCUS_VERSION = 1
DEFAULT_SOURCE_WIDTH = 1920
DEFAULT_SOURCE_HEIGHT = 1080
MIN_OUTPUT_WIDTH = 240
MAX_OUTPUT_WIDTH = 2160
MIN_OUTPUT_HEIGHT = 240
MAX_OUTPUT_HEIGHT = 3840
MIN_GAP_PX = 0
MAX_GAP_PX = 240
MIN_PIP_SCALE = 0.15
MAX_PIP_SCALE = 0.60
MIN_SPLIT_RATIO = 0.20
MAX_SPLIT_RATIO = 0.80
DEFAULT_SPLIT_RATIO = 0.38
FLOAT_TOLERANCE = 1e-6

SUPPORTED_LAYOUTS = ("stacked", "picture_in_picture", "equal_split")
SUPPORTED_FITS = ("cover", "contain")
SUPPORTED_PIP_POSITIONS = ("top-left", "top-right", "bottom-left", "bottom-right")
SUPPORTED_BG_TYPES = ("solid", "blurred")

_HEX_3_RE = re.compile(r"^#([0-9a-fA-F]{3})$")
_HEX_6_RE = re.compile(r"^#([0-9a-fA-F]{6})$")
_PATH_SCRUB_RE = re.compile(r"(?:[A-Za-z]:\\[^\s'\"]+|/(?:[^\s/'\"]+/)+[^\s'\"]*)")


class DualFocusValidationError(ValueError):
    """Raised when Dual Focus Crop settings fail validation."""


class DualFocusRenderError(RuntimeError):
    """Safe user-facing render error (never exposes internal server paths or secrets)."""


def sanitize_error_message(message: str, fallback: str = "Dual Focus Crop render failed.") -> str:
    """Strip internal filesystem paths and noisy command lines from user-facing messages."""
    text = (message or "").strip()
    if not text:
        return fallback
    cleaned = _PATH_SCRUB_RE.sub("[file]", text)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if len(cleaned) > 280:
        cleaned = cleaned[:277] + "..."
    return cleaned or fallback


def _js_round(value: float) -> int:
    """Match JavaScript Math.round() semantics for non-negative geometry values."""
    if value >= 0:
        return int(math.floor(value + 0.5))
    return -int(math.floor(-value + 0.5))


def _clamp(value: float, low: float, high: float) -> float:
    if not math.isfinite(value):
        return low
    if low > high:
        return low
    return max(low, min(high, value))


def _round_to_even(value: float, min_even: int = 2, max_even: Optional[int] = None) -> int:
    base = _js_round(value)
    even = base if base % 2 == 0 else base - 1
    if even < min_even:
        even = min_even
    if max_even is not None:
        safe_max = max_even if max_even % 2 == 0 else max_even - 1
        even = min(even, max(min_even, safe_max))
    return even


def _parse_fps(rate: str) -> float:
    try:
        if "/" in rate:
            num, den = rate.split("/", 1)
            den_f = float(den)
            return float(num) / den_f if den_f else 0.0
        return float(rate)
    except (ValueError, ZeroDivisionError):
        return 0.0


@dataclass(frozen=True)
class DisplayVideoInfo:
    coded_width: int
    coded_height: int
    display_width: int
    display_height: int
    rotation: int
    fps: float
    duration: float
    has_audio: bool
    codec: str = ""
    pix_fmt: str = ""


def probe_display_video(path: pathlib.Path) -> DisplayVideoInfo:
    """
    Probe actual video metadata using ffprobe, accounting for rotation metadata so
    crop coordinates match the displayed orientation seen in the browser.
    """
    video_path = pathlib.Path(path)
    if not video_path.exists() or not video_path.is_file():
        raise DualFocusRenderError("Source video file could not be found.")

    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "stream=index,codec_type,width,height,avg_frame_rate,r_frame_rate,codec_name,pix_fmt,duration"
        ":stream_tags=rotate:stream_side_data=rotation:format=duration",
        "-of",
        "json",
        str(video_path),
    ]
    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )
    except FileNotFoundError as exc:
        raise DualFocusRenderError("FFprobe is not available on the server.") from exc
    except subprocess.TimeoutExpired as exc:
        raise DualFocusRenderError("Timed out while inspecting source video metadata.") from exc

    if proc.returncode != 0:
        logger.warning("[dual_focus] ffprobe failed: %s", proc.stderr.strip())
        raise DualFocusRenderError("Source video could not be read or appears corrupted.")

    try:
        data = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError as exc:
        raise DualFocusRenderError("Unable to parse source video metadata.") from exc

    streams = data.get("streams") or []
    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    if not video_stream:
        raise DualFocusRenderError("Source file does not contain a video stream.")

    has_audio = any(s.get("codec_type") == "audio" for s in streams)

    coded_w = int(video_stream.get("width") or 0)
    coded_h = int(video_stream.get("height") or 0)
    if coded_w < 2 or coded_h < 2:
        raise DualFocusRenderError("Source video has invalid frame dimensions.")

    rotation = 0
    tags = video_stream.get("tags") or {}
    if isinstance(tags, dict) and tags.get("rotate") is not None:
        try:
            rotation = int(round(float(tags["rotate"])))
        except (TypeError, ValueError):
            rotation = 0

    if rotation == 0:
        for side in video_stream.get("side_data_list") or []:
            if isinstance(side, dict) and side.get("rotation") is not None:
                try:
                    rotation = int(round(float(side["rotation"])))
                    break
                except (TypeError, ValueError):
                    continue

    rot_mod = abs(rotation) % 360
    if rot_mod in (90, 270):
        display_w, display_h = coded_h, coded_w
    else:
        display_w, display_h = coded_w, coded_h

    fps = (
        _parse_fps(str(video_stream.get("avg_frame_rate") or ""))
        or _parse_fps(str(video_stream.get("r_frame_rate") or ""))
        or 30.0
    )

    duration = 0.0
    for raw_dur in ((data.get("format") or {}).get("duration"), video_stream.get("duration")):
        try:
            parsed_d = float(raw_dur)
            if math.isfinite(parsed_d) and parsed_d > 0:
                duration = parsed_d
                break
        except (TypeError, ValueError):
            continue

    return DisplayVideoInfo(
        coded_width=coded_w,
        coded_height=coded_h,
        display_width=display_w,
        display_height=display_h,
        rotation=rotation,
        fps=fps,
        duration=duration,
        has_audio=has_audio,
        codec=str(video_stream.get("codec_name") or ""),
        pix_fmt=str(video_stream.get("pix_fmt") or ""),
    )


def compute_min_normalized_crop_size(
    source_width: int = DEFAULT_SOURCE_WIDTH,
    source_height: int = DEFAULT_SOURCE_HEIGHT,
) -> Tuple[float, float, int, int]:
    """Return (min_norm_w, min_norm_h, min_px_w, min_px_h) matching frontend validation."""
    safe_w = source_width if source_width >= 2 else DEFAULT_SOURCE_WIDTH
    safe_h = source_height if source_height >= 2 else DEFAULT_SOURCE_HEIGHT

    def _min_px(side: int) -> int:
        if side < 32:
            return max(2, int(math.floor(side * 0.25)))
        return min(max(16, _js_round(side * 0.04)), max(16, int(math.floor(side * 0.25))))

    min_px_w = _min_px(safe_w)
    min_px_h = _min_px(safe_h)
    return min_px_w / float(safe_w), min_px_h / float(safe_h), min_px_w, min_px_h


def normalize_hex_color(value: Any) -> str:
    if not isinstance(value, str):
        raise DualFocusValidationError("Background color must be a hex color string.")
    trimmed = value.strip()
    m6 = _HEX_6_RE.match(trimmed)
    if m6:
        return f"#{m6.group(1).upper()}"
    m3 = _HEX_3_RE.match(trimmed)
    if m3:
        r, g, b = m3.group(1).upper()
        return f"#{r}{r}{g}{g}{b}{b}"
    raise DualFocusValidationError("Background color must be a valid hex color (#RRGGBB).")


def _is_finite_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _validate_region(
    raw: Any,
    key: str,
    default_label: str,
    min_w: float,
    min_h: float,
) -> Dict[str, Any]:
    if not isinstance(raw, dict):
        raise DualFocusValidationError(f"Region '{key}' must be an object.")

    label_raw = raw.get("label", default_label)
    if not isinstance(label_raw, str):
        raise DualFocusValidationError(f"Region '{key}' label must be a string.")
    label = re.sub(r"\s+", " ", label_raw).strip()[:40] or default_label

    x = raw.get("x")
    y = raw.get("y")
    width = raw.get("width")
    height = raw.get("height")

    if not (_is_finite_num(x) and _is_finite_num(y) and _is_finite_num(width) and _is_finite_num(height)):
        raise DualFocusValidationError(f"Region '{key}' coordinates must be finite numbers.")

    xf, yf, wf, hf = float(x), float(y), float(width), float(height)
    if xf < -FLOAT_TOLERANCE or yf < -FLOAT_TOLERANCE:
        raise DualFocusValidationError(f"Region '{key}' x and y must be >= 0.")
    if wf <= 0 or hf <= 0:
        raise DualFocusValidationError(f"Region '{key}' width and height must be > 0.")
    if xf + wf > 1.0 + FLOAT_TOLERANCE or yf + hf > 1.0 + FLOAT_TOLERANCE:
        raise DualFocusValidationError(f"Region '{key}' exceeds normalized bounds (0–1).")
    if wf < min_w - FLOAT_TOLERANCE or hf < min_h - FLOAT_TOLERANCE:
        raise DualFocusValidationError(f"Region '{key}' is smaller than minimum crop dimensions.")

    cx = max(0.0, min(1.0, xf))
    cy = max(0.0, min(1.0, yf))
    cw = min(1.0 - cx, max(min_w, wf))
    ch = min(1.0 - cy, max(min_h, hf))

    return {
        "label": label,
        "x": cx,
        "y": cy,
        "width": cw,
        "height": ch,
    }


def validate_dual_focus_settings(
    raw: Any,
    source_width: int = DEFAULT_SOURCE_WIDTH,
    source_height: int = DEFAULT_SOURCE_HEIGHT,
    source_duration: float = 0.0,
) -> Dict[str, Any]:
    """Validate Dual Focus Crop settings server-side against probed media metadata."""
    if not isinstance(raw, dict):
        raise DualFocusValidationError("Dual Focus settings must be a JSON object.")

    if raw.get("version") != DUAL_FOCUS_VERSION:
        raise DualFocusValidationError("Unsupported Dual Focus settings version (expected version 1).")

    min_w, min_h, _, _ = compute_min_normalized_crop_size(source_width, source_height)

    regions_raw = raw.get("regions")
    if not isinstance(regions_raw, dict):
        raise DualFocusValidationError("Regions 'a' and 'b' are required.")

    region_a = _validate_region(regions_raw.get("a"), "a", "Focus 1", min_w, min_h)
    region_b = _validate_region(regions_raw.get("b"), "b", "Focus 2", min_w, min_h)

    comp_raw = raw.get("composition")
    if not isinstance(comp_raw, dict):
        raise DualFocusValidationError("Composition settings are required.")

    layout = comp_raw.get("layout")
    if layout not in SUPPORTED_LAYOUTS:
        raise DualFocusValidationError(f"Unsupported layout: {layout!r}.")

    primary_region = comp_raw.get("primaryRegion", "a")
    if primary_region not in ("a", "b"):
        raise DualFocusValidationError("composition.primaryRegion must be 'a' or 'b'.")

    gap_raw = comp_raw.get("gap", 12)
    if not _is_finite_num(gap_raw) or float(gap_raw) < MIN_GAP_PX or float(gap_raw) > MAX_GAP_PX:
        raise DualFocusValidationError(f"composition.gap must be between {MIN_GAP_PX} and {MAX_GAP_PX}.")
    gap = int(round(float(gap_raw)))

    split_raw = comp_raw.get("splitRatio", DEFAULT_SPLIT_RATIO)
    if (
        not _is_finite_num(split_raw)
        or float(split_raw) < MIN_SPLIT_RATIO
        or float(split_raw) > MAX_SPLIT_RATIO
    ):
        raise DualFocusValidationError(
            f"composition.splitRatio must be between {MIN_SPLIT_RATIO} and {MAX_SPLIT_RATIO}."
        )
    split_ratio = float(split_raw)

    bg_raw = comp_raw.get("background", {"type": "solid", "color": "#000000"})
    if not isinstance(bg_raw, dict):
        raise DualFocusValidationError("composition.background must be an object.")
    bg_type = bg_raw.get("type", "solid")
    if bg_type not in SUPPORTED_BG_TYPES:
        raise DualFocusValidationError("composition.background.type must be 'solid' or 'blurred'.")
    bg_color = normalize_hex_color(bg_raw.get("color", "#000000"))

    pip_raw = comp_raw.get("pictureInPicture", {"scale": 0.32, "position": "top-right"})
    if not isinstance(pip_raw, dict):
        raise DualFocusValidationError("composition.pictureInPicture must be an object.")
    pip_scale_raw = pip_raw.get("scale", 0.32)
    if (
        not _is_finite_num(pip_scale_raw)
        or float(pip_scale_raw) < MIN_PIP_SCALE
        or float(pip_scale_raw) > MAX_PIP_SCALE
    ):
        raise DualFocusValidationError(
            f"pictureInPicture.scale must be between {MIN_PIP_SCALE} and {MAX_PIP_SCALE}."
        )
    pip_position = pip_raw.get("position", "top-right")
    if pip_position not in SUPPORTED_PIP_POSITIONS:
        raise DualFocusValidationError("Unsupported pictureInPicture.position.")

    out_raw = raw.get("output")
    if not isinstance(out_raw, dict):
        raise DualFocusValidationError("Output settings are required.")
    out_w = out_raw.get("width", 1080)
    out_h = out_raw.get("height", 1920)
    if (
        not isinstance(out_w, int)
        or isinstance(out_w, bool)
        or out_w % 2 != 0
        or out_w < MIN_OUTPUT_WIDTH
        or out_w > MAX_OUTPUT_WIDTH
    ):
        raise DualFocusValidationError(
            f"output.width must be an even integer between {MIN_OUTPUT_WIDTH} and {MAX_OUTPUT_WIDTH}."
        )
    if (
        not isinstance(out_h, int)
        or isinstance(out_h, bool)
        or out_h % 2 != 0
        or out_h < MIN_OUTPUT_HEIGHT
        or out_h > MAX_OUTPUT_HEIGHT
    ):
        raise DualFocusValidationError(
            f"output.height must be an even integer between {MIN_OUTPUT_HEIGHT} and {MAX_OUTPUT_HEIGHT}."
        )

    fit = out_raw.get("fit", "cover")
    if fit not in SUPPORTED_FITS:
        raise DualFocusValidationError("output.fit must be 'cover' or 'contain'.")

    validated: Dict[str, Any] = {
        "version": 1,
        "source": {
            "width": int(source_width),
            "height": int(source_height),
            "duration": float(source_duration),
        },
        "regions": {
            "a": region_a,
            "b": region_b,
        },
        "composition": {
            "layout": layout,
            "primaryRegion": primary_region,
            "gap": gap,
            "splitRatio": split_ratio,
            "background": {
                "type": bg_type,
                "color": bg_color,
            },
            "pictureInPicture": {
                "scale": float(pip_scale_raw),
                "position": pip_position,
            },
        },
        "output": {
            "width": out_w,
            "height": out_h,
            "fit": fit,
        },
    }

    trim_raw = raw.get("trim")
    if trim_raw is not None:
        if not isinstance(trim_raw, dict):
            raise DualFocusValidationError("trim must be an object with start and end.")
        t_start = trim_raw.get("start")
        t_end = trim_raw.get("end")
        if not (_is_finite_num(t_start) and _is_finite_num(t_end)):
            raise DualFocusValidationError("trim.start and trim.end must be finite numbers.")
        sf, ef = float(t_start), float(t_end)
        if sf < 0 or ef <= sf:
            raise DualFocusValidationError("trim.end must be strictly greater than trim.start.")
        if source_duration > 0 and (sf >= source_duration or ef > source_duration + 0.5):
            raise DualFocusValidationError("trim range exceeds source video duration.")
        validated["trim"] = {"start": sf, "end": ef}

    return validated


@dataclass(frozen=True)
class PixelRect:
    x: int
    y: int
    width: int
    height: int


@dataclass(frozen=True)
class PanelFitPlan:
    crop_w: int
    crop_h: int
    panel_w: int
    panel_h: int
    scaled_w: int
    scaled_h: int
    draw_x: int
    draw_y: int
    draw_w: int
    draw_h: int
    crop_offset_x: int
    crop_offset_y: int


@dataclass(frozen=True)
class CompositionPanelPlan:
    region_key: str
    source_crop: PixelRect
    panel_rect: PixelRect
    fit_plan: PanelFitPlan
    z_index: int
    border_width: int = 0
    border_color: str = ""


@dataclass(frozen=True)
class CompositionPlan:
    src_w: int
    src_h: int
    out_w: int
    out_h: int
    layout: str
    fit: str
    background_type: str
    background_color: str
    panels: List[CompositionPanelPlan]


def compute_source_crop_pixels(region: Dict[str, Any], src_w: int, src_h: int) -> PixelRect:
    """Convert normalized region coordinates into encoder-safe even pixel bounds."""
    safe_src_w = max(2, int(round(src_w)))
    safe_src_h = max(2, int(round(src_h)))
    max_even_w = safe_src_w - (safe_src_w % 2)
    max_even_h = safe_src_h - (safe_src_h % 2)

    width = _round_to_even(float(region["width"]) * safe_src_w, 2, max_even_w)
    height = _round_to_even(float(region["height"]) * safe_src_h, 2, max_even_h)

    max_x = max(0, max_even_w - width)
    max_y = max(0, max_even_h - height)
    x = _round_to_even(float(region["x"]) * safe_src_w, 0, max_x)
    y = _round_to_even(float(region["y"]) * safe_src_h, 0, max_y)

    return PixelRect(x=x, y=y, width=width, height=height)


def compute_panel_fit(
    crop_w: int,
    crop_h: int,
    panel_x: int,
    panel_y: int,
    panel_w: int,
    panel_h: int,
    fit: str,
) -> PanelFitPlan:
    """Compute uniform cover/contain scaling and placement identical to frontend canvas."""
    safe_crop_w = max(2, crop_w)
    safe_crop_h = max(2, crop_h)
    safe_panel_w = max(2, panel_w)
    safe_panel_h = max(2, panel_h)

    if fit == "contain":
        scale = min(safe_panel_w / float(safe_crop_w), safe_panel_h / float(safe_crop_h))
        scaled_w = max(2, min(safe_panel_w, _round_to_even(safe_crop_w * scale, 2, safe_panel_w)))
        scaled_h = max(2, min(safe_panel_h, _round_to_even(safe_crop_h * scale, 2, safe_panel_h)))
        offset_x = (safe_panel_w - scaled_w) // 2
        offset_y = (safe_panel_h - scaled_h) // 2
        return PanelFitPlan(
            crop_w=safe_crop_w,
            crop_h=safe_crop_h,
            panel_w=safe_panel_w,
            panel_h=safe_panel_h,
            scaled_w=scaled_w,
            scaled_h=scaled_h,
            draw_x=panel_x + offset_x,
            draw_y=panel_y + offset_y,
            draw_w=scaled_w,
            draw_h=scaled_h,
            crop_offset_x=0,
            crop_offset_y=0,
        )

    # cover
    scale = max(safe_panel_w / float(safe_crop_w), safe_panel_h / float(safe_crop_h))
    scaled_w = max(safe_panel_w, int(math.ceil(safe_crop_w * scale)))
    scaled_h = max(safe_panel_h, int(math.ceil(safe_crop_h * scale)))
    if scaled_w % 2 != 0:
        scaled_w += 1
    if scaled_h % 2 != 0:
        scaled_h += 1

    crop_offset_x = max(0, (scaled_w - safe_panel_w) // 2)
    crop_offset_y = max(0, (scaled_h - safe_panel_h) // 2)

    return PanelFitPlan(
        crop_w=safe_crop_w,
        crop_h=safe_crop_h,
        panel_w=safe_panel_w,
        panel_h=safe_panel_h,
        scaled_w=scaled_w,
        scaled_h=scaled_h,
        draw_x=panel_x,
        draw_y=panel_y,
        draw_w=safe_panel_w,
        draw_h=safe_panel_h,
        crop_offset_x=crop_offset_x,
        crop_offset_y=crop_offset_y,
    )


def compute_composition_plan(
    settings: Dict[str, Any],
    source_width: int,
    source_height: int,
) -> CompositionPlan:
    """Compute exact output panel placement and scaling math matching the browser canvas preview."""
    src_w = max(2, int(round(source_width)))
    src_h = max(2, int(round(source_height)))
    out_w = _round_to_even(settings["output"]["width"], 2)
    out_h = _round_to_even(settings["output"]["height"], 2)
    fit = settings["output"]["fit"]

    comp = settings["composition"]
    layout = comp["layout"]
    primary_key = comp["primaryRegion"]
    secondary_key = "b" if primary_key == "a" else "a"

    crops = {
        "a": compute_source_crop_pixels(settings["regions"]["a"], src_w, src_h),
        "b": compute_source_crop_pixels(settings["regions"]["b"], src_w, src_h),
    }

    panels: List[CompositionPanelPlan] = []

    if layout == "picture_in_picture":
        main_crop = crops[primary_key]
        overlay_crop = crops[secondary_key]
        panels.append(
            CompositionPanelPlan(
                region_key=primary_key,
                source_crop=main_crop,
                panel_rect=PixelRect(0, 0, out_w, out_h),
                fit_plan=compute_panel_fit(main_crop.width, main_crop.height, 0, 0, out_w, out_h, fit),
                z_index=1,
            )
        )

        pip = comp["pictureInPicture"]
        pip_scale = _clamp(float(pip["scale"]), MIN_PIP_SCALE, MAX_PIP_SCALE)
        pip_w = _round_to_even(out_w * pip_scale, 2, out_w - 16)
        crop_aspect = overlay_crop.width / float(max(1, overlay_crop.height))
        min_pip_h = max(48, _js_round(pip_w * 0.45))
        max_pip_h = max(min_pip_h, _js_round(out_h * 0.42))
        raw_pip_h = _clamp(_js_round(pip_w / crop_aspect), float(min_pip_h), float(max_pip_h))
        pip_h = _round_to_even(raw_pip_h, 2, max_pip_h)

        margin = _round_to_even(out_w * 0.035, 8)
        pos = pip["position"]
        pip_x = max(0, out_w - pip_w - margin) if pos.endswith("right") else margin
        pip_y = max(0, out_h - pip_h - margin) if pos.startswith("bottom") else margin

        panels.append(
            CompositionPanelPlan(
                region_key=secondary_key,
                source_crop=overlay_crop,
                panel_rect=PixelRect(pip_x, pip_y, pip_w, pip_h),
                fit_plan=compute_panel_fit(
                    overlay_crop.width, overlay_crop.height, pip_x, pip_y, pip_w, pip_h, fit
                ),
                z_index=2,
                border_width=2,
                border_color="#262B38",
            )
        )
    else:
        max_gap = int(math.floor(out_h * 0.25))
        safe_gap = _round_to_even(_clamp(float(comp["gap"]), 0.0, float(max_gap)), 0, max_gap)
        usable_h = max(4, out_h - safe_gap)

        if layout == "equal_split":
            top_h = _round_to_even(usable_h // 2, 2, usable_h - 2)
            bot_h = top_h
        else:
            ratio = _clamp(float(comp.get("splitRatio", DEFAULT_SPLIT_RATIO)), MIN_SPLIT_RATIO, MAX_SPLIT_RATIO)
            top_h = _round_to_even(usable_h * ratio, 2, usable_h - 2)
            bot_h = max(2, usable_h - top_h)
            if bot_h % 2 != 0:
                bot_h = max(2, bot_h - 1)

        bot_y = max(top_h, out_h - bot_h)
        top_crop = crops[primary_key]
        bot_crop = crops[secondary_key]

        panels.append(
            CompositionPanelPlan(
                region_key=primary_key,
                source_crop=top_crop,
                panel_rect=PixelRect(0, 0, out_w, top_h),
                fit_plan=compute_panel_fit(top_crop.width, top_crop.height, 0, 0, out_w, top_h, fit),
                z_index=1,
            )
        )
        panels.append(
            CompositionPanelPlan(
                region_key=secondary_key,
                source_crop=bot_crop,
                panel_rect=PixelRect(0, bot_y, out_w, bot_h),
                fit_plan=compute_panel_fit(bot_crop.width, bot_crop.height, 0, bot_y, out_w, bot_h, fit),
                z_index=2,
            )
        )

    return CompositionPlan(
        src_w=src_w,
        src_h=src_h,
        out_w=out_w,
        out_h=out_h,
        layout=layout,
        fit=fit,
        background_type=comp["background"]["type"],
        background_color=comp["background"]["color"],
        panels=panels,
    )


def _build_panel_chain(
    panel: CompositionPanelPlan,
    fit: str,
    in_pad: str,
    out_pad: str,
) -> str:
    """Build FFmpeg crop/scale/border filter chain for a single composition panel."""
    sc = panel.source_crop
    fp = panel.fit_plan
    parts = [
        f"[{in_pad}]crop={sc.width}:{sc.height}:{sc.x}:{sc.y}",
        f"scale={fp.scaled_w}:{fp.scaled_h}:flags=lanczos",
    ]
    if fit == "cover" and (
        fp.scaled_w != fp.draw_w or fp.scaled_h != fp.draw_h or fp.crop_offset_x or fp.crop_offset_y
    ):
        parts.append(f"crop={fp.draw_w}:{fp.draw_h}:{fp.crop_offset_x}:{fp.crop_offset_y}")
    parts.append("setsar=1")
    if panel.border_width > 0 and panel.border_color:
        hex_col = panel.border_color.lstrip("#")
        parts.append(f"drawbox=x=0:y=0:w=iw:h=ih:color=0x{hex_col}:t={panel.border_width}")
    return ",".join(parts) + f"[{out_pad}]"


def _append_overlay_filters(
    base_graph: str,
    base_pad: str,
    ass_filter: Optional[str],
    progress_filter: Optional[str],
) -> str:
    """Append optional ASS subtitle and progress-bar filters onto a composited stream."""
    if not ass_filter and not progress_filter:
        return base_graph

    graph = base_graph
    tail = f"[{base_pad}]"
    if ass_filter:
        graph += f";{tail}{ass_filter}[v_sub]"
        tail = "[v_sub]"
    if progress_filter:
        graph += f";{tail}null[pmain];{progress_filter},format=yuv420p[v]"
    else:
        graph += f";{tail}format=yuv420p[v]"
    return graph


def build_dual_focus_filter_graph(
    plan: CompositionPlan,
    ass_filter: Optional[str] = None,
    progress_filter: Optional[str] = None,
) -> str:
    """
    Build a deterministic FFmpeg filter_complex graph from a validated CompositionPlan.
    Derives background canvas from [0:v] so PTS, FPS, and VFR timing match the source stream.
    """
    if len(plan.panels) != 2:
        raise DualFocusValidationError("Dual Focus composition requires exactly two panels.")

    p0, p1 = sorted(plan.panels, key=lambda p: p.z_index)
    has_overlays = bool(ass_filter or progress_filter)
    base_pad = "v_comp" if has_overlays else "v"
    tail_fmt = "" if has_overlays else ",format=yuv420p"

    # Optimize PiP + cover: main panel fills the entire output canvas cleanly
    if plan.layout == "picture_in_picture" and plan.fit == "cover":
        p0_chain = _build_panel_chain(p0, plan.fit, "s0", "p0")
        p1_chain = _build_panel_chain(p1, plan.fit, "s1", "p1")
        base_graph = (
            "[0:v]split=2[s0][s1];"
            f"{p0_chain};"
            f"{p1_chain};"
            f"[p0][p1]overlay=x={p1.fit_plan.draw_x}:y={p1.fit_plan.draw_y},"
            f"setsar=1{tail_fmt}[{base_pad}]"
        )
        return _append_overlay_filters(base_graph, base_pad, ass_filter, progress_filter)

    if plan.background_type == "blurred":
        bw = max(2, _round_to_even(plan.out_w / 4.0, 2))
        bh = max(2, _round_to_even(plan.out_h / 4.0, 2))
        bg_chain = (
            f"[bgsrc]scale={bw}:{bh}:force_original_aspect_ratio=increase,"
            f"crop={bw}:{bh},boxblur=luma_radius=8:luma_power=2,"
            f"scale={plan.out_w}:{plan.out_h}:flags=bilinear,setsar=1,eq=brightness=-0.08[bg]"
        )
    else:
        hex_col = plan.background_color.lstrip("#")
        bg_chain = (
            f"[bgsrc]scale=16:16:flags=fast_bilinear,format=yuv420p,"
            f"drawbox=x=0:y=0:w=16:h=16:color=0x{hex_col}:t=fill,"
            f"scale={plan.out_w}:{plan.out_h}:flags=neighbor,setsar=1[bg]"
        )

    p0_chain = _build_panel_chain(p0, plan.fit, "s0", "p0")
    p1_chain = _build_panel_chain(p1, plan.fit, "s1", "p1")

    base_graph = (
        "[0:v]split=3[bgsrc][s0][s1];"
        f"{bg_chain};"
        f"{p0_chain};"
        f"{p1_chain};"
        f"[bg][p0]overlay=x={p0.fit_plan.draw_x}:y={p0.fit_plan.draw_y}[tmp0];"
        f"[tmp0][p1]overlay=x={p1.fit_plan.draw_x}:y={p1.fit_plan.draw_y},"
        f"setsar=1{tail_fmt}[{base_pad}]"
    )
    return _append_overlay_filters(base_graph, base_pad, ass_filter, progress_filter)


def render_dual_focus_clip(
    source_path: pathlib.Path,
    out_path: pathlib.Path,
    plan: CompositionPlan,
    has_audio: bool,
    encoder: Optional[str] = None,
    loudnorm: bool = True,
    ass_path: Optional[pathlib.Path] = None,
    fonts_dir: Optional[pathlib.Path] = None,
    progress_bar: bool = False,
    clip_duration: Optional[float] = None,
    trim_start: Optional[float] = None,
    trim_end: Optional[float] = None,
    app_settings: Optional[Settings] = None,
    timeout_seconds: int = 1800,
) -> str:
    """Render a single clip using a Dual Focus CompositionPlan with optional ASS captions and progress bar."""
    from .reframe import _ass_filter
    from .retention import build_progress_bar_filter

    s = app_settings or default_settings
    src_path = pathlib.Path(source_path)
    out_path = pathlib.Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    ass_filter: Optional[str] = None
    run_cwd: Optional[pathlib.Path] = None
    if ass_path is not None:
        ass_filter, run_cwd = _ass_filter(pathlib.Path(ass_path), pathlib.Path(fonts_dir) if fonts_dir else None)

    prog_filter: Optional[str] = None
    if progress_bar and clip_duration and clip_duration > 0:
        prog_filter = build_progress_bar_filter(clip_duration, out_w=plan.out_w, out_h=plan.out_h)

    filter_graph = build_dual_focus_filter_graph(plan, ass_filter=ass_filter, progress_filter=prog_filter)
    script_path = out_path.with_suffix(".df.filter.txt")
    script_path.write_text(filter_graph, encoding="utf-8")

    chosen_encoder = resolve_encoder(
        encoder or s.video_encoder,
        fallback=s.enable_encoder_fallback,
    )

    def _run_ffmpeg(enc: str) -> subprocess.CompletedProcess:
        cmd: List[str] = ["ffmpeg", "-loglevel", "error", "-y"]
        if trim_start is not None and trim_end is not None:
            cmd += ["-ss", f"{trim_start:.3f}", "-i", str(src_path.resolve()), "-t", f"{trim_end - trim_start:.3f}"]
        else:
            cmd += ["-i", str(src_path.resolve())]

        cmd += ["-filter_complex_script", str(script_path.resolve()), "-map", "[v]"]
        if has_audio:
            cmd += ["-map", "0:a:0"]
            if loudnorm:
                cmd += ["-af", get_loudnorm_filter()]
        else:
            cmd += ["-an"]

        cmd += build_encoder_args(enc, s)
        cmd += ["-movflags", "+faststart"]
        if has_audio:
            cmd += ["-c:a", "aac", "-b:a", "192k"]
        cmd.append(str(out_path.resolve()))

        logger.info(
            "[dual_focus] Rendering layout=%s size=%dx%d fit=%s audio=%s captions=%s progress=%s encoder=%s",
            plan.layout,
            plan.out_w,
            plan.out_h,
            plan.fit,
            has_audio,
            bool(ass_filter),
            bool(prog_filter),
            enc,
        )
        return subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(run_cwd) if run_cwd else None,
            timeout=timeout_seconds,
        )

    try:
        proc = _run_ffmpeg(chosen_encoder)
        if proc.returncode != 0 and chosen_encoder != "libx264" and s.enable_encoder_fallback:
            logger.warning("[dual_focus] Encoder %s failed; retrying with libx264.", chosen_encoder)
            chosen_encoder = "libx264"
            proc = _run_ffmpeg("libx264")

        if proc.returncode != 0:
            logger.error("[dual_focus] FFmpeg failed: %s", (proc.stderr or "")[-1200:])
            raise DualFocusRenderError(
                "FFmpeg failed while rendering the Dual Focus composition. Check source integrity and crop bounds."
            )

        if not out_path.exists() or out_path.stat().st_size == 0:
            raise DualFocusRenderError("Rendered output video file was missing or empty.")

        return chosen_encoder
    finally:
        try:
            script_path.unlink(missing_ok=True)
        except OSError:
            pass


def render_dual_focus_video(
    source_path: pathlib.Path,
    out_dir: pathlib.Path,
    raw_settings: Dict[str, Any],
    job_id: str,
    work_dir: Optional[pathlib.Path] = None,
    encoder: Optional[str] = None,
    loudnorm: bool = True,
    captions: bool = False,
    caption_style: Optional[str] = None,
    provider: Optional[str] = None,
    hook_overlay: bool = False,
    progress_bar: bool = False,
    soundtrack_path: Optional[pathlib.Path] = None,
    soundtrack_volume: float = 0.18,
    soundtrack_mode: str = "auto",
    soundtrack_start: float = 0.0,
    soundtrack_end: Optional[float] = None,
    soundtrack_overflow: str = "trim",
    template: str = "none",
    template_display_name: str = "Your Name",
    template_handle: str = "@yourhandle",
    app_settings: Optional[Settings] = None,
    timeout_seconds: int = 1800,
) -> Dict[str, Any]:
    """
    Execute a Dual Focus Crop render into `out_dir`, updating progress.json, optionally burning
    captions/overlays/soundtrack/social template, extracting a cover image, and writing metadata.json.
    """
    from .captions import FONTS_DIR, build_ass, get_style
    from .ingest import extract_audio
    from .pipeline import get_transcript, slugify, write_progress
    from .social_templates import apply_social_template, validate_social_template
    from .soundtrack import analyze_soundtrack, mix_manual_soundtrack, mix_soundtrack

    if app_settings is not None:
        s = app_settings
    elif provider or encoder:
        s = Settings.create_custom(provider=provider, video_encoder=encoder)
    else:
        s = default_settings

    validated_template = validate_social_template(template)
    resolved_style = get_style(caption_style or s.caption_style, s.caption_position or None) if captions else None

    src_path = pathlib.Path(source_path)
    out_dir = pathlib.Path(out_dir)
    job_work_dir = pathlib.Path(work_dir) if work_dir else out_dir

    job_work_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)

    write_progress(job_work_dir, "ingest", 10, "Inspecting source video metadata...", out_dir)
    ass_path: Optional[pathlib.Path] = None

    try:
        info = probe_display_video(src_path)
        validated = validate_dual_focus_settings(
            raw_settings,
            source_width=info.display_width,
            source_height=info.display_height,
            source_duration=info.duration,
        )
        plan = compute_composition_plan(validated, info.display_width, info.display_height)

        trim = validated.get("trim")
        trim_start: Optional[float] = float(trim["start"]) if trim else None
        trim_end: Optional[float] = float(trim["end"]) if trim else None
        if trim_start is not None and trim_end is not None and info.duration > 0:
            trim_end = min(trim_end, info.duration)
            if trim_end <= trim_start:
                raise DualFocusValidationError("trim.end must be greater than trim.start within video duration.")
        effective_duration = (
            round(trim_end - trim_start, 2)
            if trim_start is not None and trim_end is not None
            else round(info.duration, 2)
        )

        label_a = validated["regions"]["a"]["label"]
        label_b = validated["regions"]["b"]["label"]
        hook_text = f"{label_a} & {label_b}"

        clip_words: List[Dict[str, Any]] = []
        if captions and info.has_audio and resolved_style is not None:
            write_progress(job_work_dir, "transcribe", 22, "Transcribing speech for burned-in captions...", out_dir)
            wav_path = job_work_dir / "audio.wav"
            if not wav_path.exists():
                extract_audio(src_path, wav_path)
            tr_data = get_transcript(wav_path, job_work_dir, s=s)
            win_start = trim_start if trim_start is not None else 0.0
            win_end = trim_end if trim_end is not None else (info.duration if info.duration > 0 else float("inf"))
            for seg in tr_data.get("segments", []):
                for w in seg.get("words", []):
                    ws = float(w.get("start", 0.0))
                    if win_start <= ws <= win_end:
                        clip_words.append(w)

        if (captions and clip_words and resolved_style is not None) or hook_overlay:
            ass_style = resolved_style or get_style(caption_style or s.caption_style, s.caption_position or None)
            ass_path = job_work_dir / "dual_focus.ass"
            ass_path.write_text(
                build_ass(
                    clip_words,
                    clip_start=trim_start if trim_start is not None else 0.0,
                    style=ass_style,
                    play_w=plan.out_w,
                    play_h=plan.out_h,
                    hook=hook_text if hook_overlay else None,
                    hook_duration=2.5,
                    enable_keywords=True,
                    enable_emojis=False,
                ),
                encoding="utf-8",
            )

        write_progress(
            job_work_dir,
            "reframe",
            45,
            f"Compositing {validated['composition']['layout'].replace('_', ' ')} ({plan.out_w}x{plan.out_h})...",
            out_dir,
        )

        safe_stem = slugify(src_path.stem or "dual_focus", max_len=36)
        clip_filename = f"01_{safe_stem}_dual_focus.mp4"
        out_video_path = out_dir / clip_filename

        chosen_encoder = render_dual_focus_clip(
            source_path=src_path,
            out_path=out_video_path,
            plan=plan,
            has_audio=info.has_audio,
            encoder=encoder,
            loudnorm=loudnorm,
            ass_path=ass_path,
            fonts_dir=FONTS_DIR if ass_path is not None else None,
            progress_bar=progress_bar,
            clip_duration=effective_duration if effective_duration > 0 else info.duration,
            trim_start=trim_start,
            trim_end=trim_end,
            app_settings=s,
            timeout_seconds=timeout_seconds,
        )

        soundtrack_record: Optional[Dict[str, Any]] = None
        if soundtrack_path is not None:
            resolved_soundtrack = pathlib.Path(soundtrack_path).expanduser().resolve()
            if resolved_soundtrack.is_file():
                write_progress(job_work_dir, "export", 75, "Mixing background soundtrack...", out_dir)
                clip_dur = max(0.2, effective_duration or info.duration or 1.0)
                if soundtrack_mode == "manual":
                    if soundtrack_end is None or soundtrack_end <= soundtrack_start:
                        raise DualFocusValidationError("Manual soundtrack mode requires a valid start and end selection.")
                    soundtrack_record = mix_manual_soundtrack(
                        out_video_path,
                        resolved_soundtrack,
                        clip_duration=clip_dur,
                        start_seconds=soundtrack_start,
                        end_seconds=soundtrack_end,
                        volume=soundtrack_volume,
                        overflow_behavior=soundtrack_overflow,
                    )
                else:
                    profile = analyze_soundtrack(resolved_soundtrack)
                    soundtrack_record = mix_soundtrack(
                        out_video_path,
                        resolved_soundtrack,
                        profile,
                        clip_duration=clip_dur,
                        volume=soundtrack_volume,
                        clip_rank=1,
                    )

        title = f"{label_a} + {label_b} ({plan.layout.replace('_', ' ').title()})"
        if validated_template != "none":
            write_progress(job_work_dir, "export", 84, f"Applying {validated_template} social card...", out_dir)
            apply_social_template(
                out_video_path,
                validated_template,
                title=title,
                hook=hook_text,
                display_name=template_display_name,
                handle=template_handle,
                settings=s,
                encoder=chosen_encoder,
            )

        write_progress(job_work_dir, "export", 92, "Extracting cover frame and writing manifest...", out_dir)

        cover_path = out_dir / f"01_{safe_stem}_dual_focus_cover.jpg"
        cover_image_str: Optional[str] = None
        try:
            pick_cover_frame(out_video_path, cover_path)
            cover_image_str = str(cover_path.resolve())
        except Exception as exc:
            logger.debug("[dual_focus] Cover extraction skipped: %s", exc)

        rendered_info = probe_display_video(out_video_path)
        clip_record: Dict[str, Any] = {
            "rank": 1,
            "clip_id": f"{job_id}_clip_1",
            "title": title,
            "score": 100,
            "hook": hook_text,
            "reason": f"Dual Focus Crop ({plan.layout.replace('_', ' ')}, {plan.out_w}x{plan.out_h}, {plan.fit}).",
            "start": trim_start if trim_start is not None else 0.0,
            "end": trim_end if trim_end is not None else round(rendered_info.duration or effective_duration, 2),
            "duration": round(rendered_info.duration or effective_duration, 2),
            "file": str(out_video_path.resolve()),
            "captions": bool(captions and (clip_words or hook_overlay)),
            "caption_style": resolved_style.key if (captions and resolved_style is not None) else None,
            "layout": f"dual_focus:{plan.layout}",
            "encoder": chosen_encoder,
            "hook_overlay": bool(hook_overlay),
            "progress_bar": bool(progress_bar),
            "loudnorm": bool(loudnorm and info.has_audio),
            "template": validated_template,
            "template_display_name": template_display_name,
            "template_handle": template_handle,
            "dual_focus_settings": validated,
            "publish": {},
        }
        if cover_image_str:
            clip_record["cover_image"] = cover_image_str
        if soundtrack_record:
            clip_record["soundtrack"] = soundtrack_record

        manifest: Dict[str, Any] = {
            "job_id": job_id,
            "mode": "dual_focus",
            "source": str(src_path),
            "clips_exported": 1,
            "source_quality": {
                "width": info.display_width,
                "height": info.display_height,
                "coded_width": info.coded_width,
                "coded_height": info.coded_height,
                "rotation": info.rotation,
                "duration": info.duration,
                "fps": info.fps,
                "has_audio": info.has_audio,
            },
            "dual_focus_settings": validated,
            "clips": [clip_record],
        }

        manifest_path = out_dir / "metadata.json"
        manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")

        write_progress(job_work_dir, "done", 100, "Dual Focus 9:16 composition ready!", out_dir)
        return manifest

    except (DualFocusValidationError, DualFocusRenderError) as exc:
        safe_msg = sanitize_error_message(str(exc))
        write_progress(job_work_dir, "error", 0, safe_msg, out_dir)
        raise
    except subprocess.TimeoutExpired as exc:
        safe_msg = "Dual Focus render timed out before completion."
        write_progress(job_work_dir, "error", 0, safe_msg, out_dir)
        raise DualFocusRenderError(safe_msg) from exc
    except Exception as exc:
        logger.exception("[dual_focus] Unexpected render failure")
        safe_msg = sanitize_error_message(str(exc), "Unexpected error during Dual Focus Crop render.")
        write_progress(job_work_dir, "error", 0, safe_msg, out_dir)
        raise DualFocusRenderError(safe_msg) from exc
    finally:
        if ass_path is not None:
            try:
                ass_path.unlink(missing_ok=True)
            except OSError:
                pass
