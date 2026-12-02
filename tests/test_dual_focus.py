"""Unit and FFmpeg integration tests for Dual Focus Crop backend."""

from __future__ import annotations

import json
import pathlib
import shutil
import subprocess
import unittest
from typing import Any, Dict

import cv2
import numpy as np

from clipper.config import Settings
from clipper.dual_focus import (
    DualFocusRenderError,
    DualFocusValidationError,
    build_dual_focus_filter_graph,
    compute_composition_plan,
    compute_min_normalized_crop_size,
    compute_source_crop_pixels,
    probe_display_video,
    render_dual_focus_video,
    sanitize_error_message,
    validate_dual_focus_settings,
)
from clipper.pipeline import run_pipeline


def _base_settings(**overrides: Any) -> Dict[str, Any]:
    cfg: Dict[str, Any] = {
        "version": 1,
        "regions": {
            "a": {"label": "Facecam", "x": 0.05, "y": 0.05, "width": 0.35, "height": 0.35},
            "b": {"label": "Gameplay", "x": 0.55, "y": 0.55, "width": 0.35, "height": 0.35},
        },
        "composition": {
            "layout": "stacked",
            "primaryRegion": "a",
            "gap": 12,
            "splitRatio": 0.4,
            "background": {"type": "solid", "color": "#000000"},
            "pictureInPicture": {"scale": 0.32, "position": "bottom-right"},
        },
        "output": {"width": 360, "height": 640, "fit": "cover"},
    }
    for key, val in overrides.items():
        cfg[key] = val
    return cfg


def _sample_rgb(video_path: pathlib.Path, norm_x: float, norm_y: float) -> tuple[int, int, int]:
    cap = cv2.VideoCapture(str(video_path))
    assert cap.isOpened()
    ok, frame = cap.read()
    cap.release()
    assert ok and frame is not None
    h, w = frame.shape[:2]
    px = max(0, min(w - 1, int(round(norm_x * w))))
    py = max(0, min(h - 1, int(round(norm_y * h))))
    b, g, r = frame[py, px]
    return int(r), int(g), int(b)


class TestDualFocusGeometryAndValidation(unittest.TestCase):
    def test_validation_accepts_valid_and_overlapping_identical_regions(self) -> None:
        cfg = _base_settings()
        cfg["regions"]["b"] = dict(cfg["regions"]["a"])
        validated = validate_dual_focus_settings(cfg, 1920, 1080, 10.0)
        self.assertEqual(validated["source"]["width"], 1920)
        self.assertEqual(validated["source"]["height"], 1080)

    def test_validation_rejects_bad_inputs(self) -> None:
        with self.assertRaises(DualFocusValidationError):
            validate_dual_focus_settings({"version": 2})

        bad_nan = _base_settings()
        bad_nan["regions"]["a"]["x"] = float("nan")
        with self.assertRaises(DualFocusValidationError):
            validate_dual_focus_settings(bad_nan, 1920, 1080)

        bad_oob = _base_settings()
        bad_oob["regions"]["a"]["x"] = 0.8
        bad_oob["regions"]["a"]["width"] = 0.3
        with self.assertRaises(DualFocusValidationError):
            validate_dual_focus_settings(bad_oob, 1920, 1080)

        bad_layout = _base_settings()
        bad_layout["composition"]["layout"] = "magic_layout"
        with self.assertRaises(DualFocusValidationError):
            validate_dual_focus_settings(bad_layout, 1920, 1080)

        bad_color = _base_settings()
        bad_color["composition"]["background"]["color"] = "#000000;drawbox=0"
        with self.assertRaises(DualFocusValidationError):
            validate_dual_focus_settings(bad_color, 1920, 1080)

        bad_tiny = _base_settings()
        bad_tiny["regions"]["a"]["width"] = 0.005
        with self.assertRaises(DualFocusValidationError):
            validate_dual_focus_settings(bad_tiny, 1920, 1080)

    def test_crop_pixels_and_filter_graphs_for_all_layouts(self) -> None:
        crop = compute_source_crop_pixels({"x": 0.99, "y": 0.99, "width": 0.05, "height": 0.05}, 641, 361)
        self.assertEqual(crop.width % 2, 0)
        self.assertEqual(crop.height % 2, 0)
        self.assertLessEqual(crop.x + crop.width, 641)
        self.assertLessEqual(crop.y + crop.height, 361)

        min_w, min_h, px_w, px_h = compute_min_normalized_crop_size(64, 64)
        self.assertEqual(px_w, 16)
        self.assertEqual(px_h, 16)
        self.assertAlmostEqual(min_w, 0.25)
        self.assertAlmostEqual(min_h, 0.25)

        for layout in ("stacked", "equal_split", "picture_in_picture"):
            cfg = _base_settings()
            cfg["composition"]["layout"] = layout
            plan = compute_composition_plan(cfg, 1280, 720)
            graph = build_dual_focus_filter_graph(plan)
            self.assertIn("crop=", graph)
            self.assertIn("overlay=", graph)
            self.assertTrue(graph.endswith("[v]"))

    def test_sanitize_error_message_hides_paths(self) -> None:
        msg = sanitize_error_message(r"Error opening C:\Users\secret\videos\raw.mp4 and /var/data/key")
        self.assertNotIn("C:\\Users", msg)
        self.assertNotIn("/var/data", msg)
        self.assertIn("[file]", msg)


class TestDualFocusFFmpegRendering(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.work_root = pathlib.Path("tests_dual_focus_workdir")
        cls.out_root = pathlib.Path("tests_dual_focus_outputs")
        shutil.rmtree(cls.work_root, ignore_errors=True)
        shutil.rmtree(cls.out_root, ignore_errors=True)
        cls.work_root.mkdir(parents=True, exist_ok=True)
        cls.out_root.mkdir(parents=True, exist_ok=True)

        # Synthetic 640x360 video with RED top-left quadrant and BLUE bottom-right quadrant + audio
        cls.quadrant_video = cls.work_root / "quadrants_with_audio.mp4"
        cls._make_quadrant_video(cls.quadrant_video, width=640, height=360, duration=2.0, with_audio=True)

        # Video with NO audio
        cls.silent_video = cls.work_root / "silent_square.mp4"
        cls._make_quadrant_video(cls.silent_video, width=360, height=360, duration=1.5, with_audio=False)

        # Portrait video
        cls.portrait_video = cls.work_root / "portrait.mp4"
        cls._make_quadrant_video(cls.portrait_video, width=360, height=640, duration=1.5, with_audio=True)

        # Rotated landscape video (coded 640x360 with rotation=90 -> display 360x640)
        cls.rotated_video = cls.work_root / "rotated_90.mp4"
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-display_rotation:v:0",
                "90",
                "-i",
                str(cls.quadrant_video),
                "-c",
                "copy",
                str(cls.rotated_video),
            ],
            capture_output=True,
            check=True,
        )

    @classmethod
    def tearDownClass(cls) -> None:
        shutil.rmtree(cls.work_root, ignore_errors=True)
        shutil.rmtree(cls.out_root, ignore_errors=True)

    @classmethod
    def _make_quadrant_video(
        cls,
        target: pathlib.Path,
        width: int,
        height: int,
        duration: float,
        with_audio: bool,
    ) -> None:
        hw, hh = width // 2, height // 2
        filter_graph = (
            f"color=c=0x101010:s={width}x{height}:r=15:d={duration}[base];"
            f"color=c=0xFF0000:s={hw}x{hh}:r=15:d={duration}[tl];"
            f"color=c=0x0000FF:s={hw}x{hh}:r=15:d={duration}[br];"
            "[base][tl]overlay=0:0[t1];"
            f"[t1][br]overlay={hw}:{hh}[v]"
        )
        cmd = ["ffmpeg", "-y", "-filter_complex", filter_graph]
        if with_audio:
            cmd += ["-f", "lavfi", "-i", f"sine=frequency=440:duration={duration}"]
        cmd += ["-map", "[v]"]
        if with_audio:
            cmd += ["-map", "0:a", "-c:a", "aac"]
        cmd += ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(target)]
        subprocess.run(cmd, capture_output=True, check=True)

    def test_stacked_and_swapped_panels_preserve_audio_once(self) -> None:
        out_dir = self.out_root / "stacked_a_top"
        cfg = _base_settings()
        cfg["source"] = {"width": 123, "height": 456, "duration": 999}  # stale client dims ignored

        manifest = render_dual_focus_video(
            self.quadrant_video,
            out_dir,
            cfg,
            job_id="job_stacked",
            work_dir=self.work_root / "job_stacked",
            encoder="libx264",
            loudnorm=False,
        )
        self.assertEqual(manifest["source_quality"]["width"], 640)
        self.assertEqual(manifest["source_quality"]["height"], 360)
        clip_path = pathlib.Path(manifest["clips"][0]["file"])
        self.assertTrue(clip_path.exists())

        probe = probe_display_video(clip_path)
        self.assertEqual((probe.display_width, probe.display_height), (360, 640))
        self.assertTrue(probe.has_audio)
        self.assertAlmostEqual(probe.duration, 2.0, delta=0.35)

        # Verify exactly 1 audio stream
        aprobe = json.loads(
            subprocess.check_output(
                ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(clip_path)],
                text=True,
            )
        )
        audio_streams = [s for s in aprobe["streams"] if s["codec_type"] == "audio"]
        self.assertEqual(len(audio_streams), 1)

        # Top panel (region A = red TL) vs bottom panel (region B = blue BR)
        top_r, top_g, top_b = _sample_rgb(clip_path, 0.5, 0.2)
        bot_r, bot_g, bot_b = _sample_rgb(clip_path, 0.5, 0.75)
        self.assertGreater(top_r, 180)
        self.assertLess(top_b, 60)
        self.assertGreater(bot_b, 180)
        self.assertLess(bot_r, 60)

        # Swap primaryRegion -> 'b' (top becomes blue, bottom becomes red)
        out_dir_swap = self.out_root / "stacked_b_top"
        cfg_swap = _base_settings()
        cfg_swap["composition"]["primaryRegion"] = "b"
        manifest_swap = render_dual_focus_video(
            self.quadrant_video,
            out_dir_swap,
            cfg_swap,
            job_id="job_stacked_swap",
            work_dir=self.work_root / "job_stacked_swap",
            encoder="libx264",
            loudnorm=True,
        )
        swap_path = pathlib.Path(manifest_swap["clips"][0]["file"])
        swap_top_r, _, swap_top_b = _sample_rgb(swap_path, 0.5, 0.2)
        swap_bot_r, _, swap_bot_b = _sample_rgb(swap_path, 0.5, 0.75)
        self.assertGreater(swap_top_b, 180)
        self.assertGreater(swap_bot_r, 180)

    def test_pip_and_equal_split_and_blurred_contain(self) -> None:
        # PiP: primary=a (red), overlay=b (blue) at bottom-right
        pip_dir = self.out_root / "pip"
        cfg_pip = _base_settings()
        cfg_pip["composition"]["layout"] = "picture_in_picture"
        cfg_pip["composition"]["primaryRegion"] = "a"
        cfg_pip["composition"]["pictureInPicture"] = {"scale": 0.4, "position": "bottom-right"}
        manifest_pip = render_dual_focus_video(
            self.quadrant_video,
            pip_dir,
            cfg_pip,
            job_id="job_pip",
            work_dir=self.work_root / "job_pip",
            encoder="libx264",
        )
        pip_path = pathlib.Path(manifest_pip["clips"][0]["file"])
        center_r, _, center_b = _sample_rgb(pip_path, 0.5, 0.4)
        corner_r, _, corner_b = _sample_rgb(pip_path, 0.8, 0.88)
        self.assertGreater(center_r, 180)
        self.assertGreater(corner_b, 180)

        # Equal split with blurred background + contain + no-audio square source
        eq_dir = self.out_root / "eq_blur_silent"
        cfg_eq = _base_settings()
        cfg_eq["composition"]["layout"] = "equal_split"
        cfg_eq["composition"]["background"] = {"type": "blurred", "color": "#000000"}
        cfg_eq["output"] = {"width": 1080, "height": 1920, "fit": "contain"}
        manifest_eq = render_dual_focus_video(
            self.silent_video,
            eq_dir,
            cfg_eq,
            job_id="job_eq_silent",
            work_dir=self.work_root / "job_eq_silent",
            encoder="libx264",
        )
        eq_path = pathlib.Path(manifest_eq["clips"][0]["file"])
        probe_eq = probe_display_video(eq_path)
        self.assertEqual((probe_eq.display_width, probe_eq.display_height), (1080, 1920))
        self.assertFalse(probe_eq.has_audio)

    def test_portrait_and_rotated_metadata_handling(self) -> None:
        rot_info = probe_display_video(self.rotated_video)
        self.assertEqual((rot_info.coded_width, rot_info.coded_height), (640, 360))
        self.assertEqual((rot_info.display_width, rot_info.display_height), (360, 640))

        # Portrait (360x640): TL quadrant is RED, BR quadrant is BLUE
        portrait_dir = self.out_root / "portrait"
        cfg_portrait = _base_settings()
        cfg_portrait["output"] = {"width": 360, "height": 640, "fit": "cover"}
        manifest_portrait = render_dual_focus_video(
            self.portrait_video,
            portrait_dir,
            cfg_portrait,
            job_id="job_portrait",
            work_dir=self.work_root / "job_portrait",
            encoder="libx264",
        )
        portrait_file = pathlib.Path(manifest_portrait["clips"][0]["file"])
        self.assertTrue(portrait_file.exists())
        p_portrait = probe_display_video(portrait_file)
        self.assertEqual((p_portrait.display_width, p_portrait.display_height), (360, 640))
        p_top_r, _, p_top_b = _sample_rgb(portrait_file, 0.5, 0.2)
        p_bot_r, _, p_bot_b = _sample_rgb(portrait_file, 0.5, 0.75)
        self.assertGreater(p_top_r, 180)
        self.assertLess(p_top_b, 60)
        self.assertGreater(p_bot_b, 180)
        self.assertLess(p_bot_r, 60)

        # Rotated 90° CCW (coded 640x360 with TL=RED, BR=BLUE -> displayed 360x640 with BL=RED, TR=BLUE)
        rot_dir = self.out_root / "rotated"
        cfg_rot = _base_settings()
        cfg_rot["regions"]["a"] = {"label": "Displayed BL Red", "x": 0.05, "y": 0.55, "width": 0.35, "height": 0.35}
        cfg_rot["regions"]["b"] = {"label": "Displayed TR Blue", "x": 0.55, "y": 0.05, "width": 0.35, "height": 0.35}
        cfg_rot["output"] = {"width": 360, "height": 640, "fit": "cover"}
        manifest_rot = render_dual_focus_video(
            self.rotated_video,
            rot_dir,
            cfg_rot,
            job_id="job_rotated",
            work_dir=self.work_root / "job_rotated",
            encoder="libx264",
        )
        rot_file = pathlib.Path(manifest_rot["clips"][0]["file"])
        self.assertTrue(rot_file.exists())
        p_rot = probe_display_video(rot_file)
        self.assertEqual((p_rot.display_width, p_rot.display_height), (360, 640))
        # Top panel must contain displayed BL (RED) and bottom panel must contain displayed TR (BLUE)
        r_top_r, r_top_g, r_top_b = _sample_rgb(rot_file, 0.5, 0.2)
        r_bot_r, r_bot_g, r_bot_b = _sample_rgb(rot_file, 0.5, 0.75)
        self.assertGreater(r_top_r, 180)
        self.assertLess(r_top_g, 60)
        self.assertLess(r_top_b, 60)
        self.assertGreater(r_bot_b, 180)
        self.assertLess(r_bot_g, 60)
        self.assertLess(r_bot_r, 60)

    def test_missing_video_stream_fails_safely(self) -> None:
        audio_only = self.work_root / "audio_only.m4a"
        subprocess.run(
            ["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "aac", str(audio_only)],
            capture_output=True,
            check=True,
        )
        with self.assertRaises(DualFocusRenderError):
            render_dual_focus_video(
                audio_only,
                self.out_root / "audio_only",
                _base_settings(),
                job_id="job_bad",
                work_dir=self.work_root / "job_bad",
            )

    def test_low_res_identical_boundary_and_trim_via_cli(self) -> None:
        # Very low-res 160x120 input, identical overlapping crops on boundaries, trim range, and CLI execution
        low_res = self.work_root / "low_res.mp4"
        self._make_quadrant_video(low_res, width=160, height=120, duration=2.0, with_audio=True)

        cfg = _base_settings()
        cfg["regions"]["a"] = {"label": "Corner", "x": 0.0, "y": 0.0, "width": 0.5, "height": 0.5}
        cfg["regions"]["b"] = {"label": "Corner Copy", "x": 0.5, "y": 0.5, "width": 0.5, "height": 0.5}
        cfg["trim"] = {"start": 0.4, "end": 1.2}
        cfg["output"] = {"width": 360, "height": 640, "fit": "cover"}

        cfg_file = self.work_root / "cli_settings.json"
        cfg_file.write_text(json.dumps(cfg), encoding="utf-8")

        cli_out = self.out_root / "cli_low_res"
        cli_work = self.work_root / "cli_low_res"
        proc = subprocess.run(
            [
                "python",
                "-m",
                "clipper.cli",
                "dual-focus",
                str(low_res),
                "--settings-file",
                str(cfg_file),
                "--job-id",
                "job_cli_low_res",
                "--workdir",
                str(cli_work),
                "--outdir",
                str(cli_out),
                "--encoder",
                "libx264",
                "--no-loudnorm",
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        self.assertEqual(proc.returncode, 0)
        manifest = json.loads((cli_out / "metadata.json").read_text(encoding="utf-8"))
        out_file = pathlib.Path(manifest["clips"][0]["file"])
        self.assertTrue(out_file.exists())
        p = probe_display_video(out_file)
        self.assertEqual((p.display_width, p.display_height), (360, 640))
        self.assertAlmostEqual(p.duration, 0.8, delta=0.3)

    def test_variable_frame_rate_and_identical_overlapping_regions(self) -> None:
        vfr_vid = self.work_root / "vfr.mp4"
        # Concat two segments with different frame rates (15fps + 30fps) to create VFR stream
        seg1 = self.work_root / "seg15.mp4"
        seg2 = self.work_root / "seg30.mp4"
        subprocess.run(
            ["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=duration=0.8:size=320x240:rate=15", "-c:v", "libx264", "-preset", "ultrafast", str(seg1)],
            capture_output=True,
            check=True,
        )
        subprocess.run(
            ["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=duration=0.8:size=320x240:rate=30", "-c:v", "libx264", "-preset", "ultrafast", str(seg2)],
            capture_output=True,
            check=True,
        )
        concat_list = self.work_root / "concat.txt"
        concat_list.write_text(f"file '{seg1.resolve().as_posix()}'\nfile '{seg2.resolve().as_posix()}'\n", encoding="utf-8")
        subprocess.run(
            ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(concat_list), "-c", "copy", str(vfr_vid)],
            capture_output=True,
            check=True,
        )

        cfg = _base_settings()
        cfg["regions"]["b"] = dict(cfg["regions"]["a"])  # Identical overlapping regions
        out_dir = self.out_root / "vfr_identical"
        manifest = render_dual_focus_video(
            vfr_vid,
            out_dir,
            cfg,
            job_id="job_vfr",
            work_dir=self.work_root / "job_vfr",
            encoder="libx264",
        )
        out_file = pathlib.Path(manifest["clips"][0]["file"])
        self.assertTrue(out_file.exists())
        p = probe_display_video(out_file)
        self.assertEqual((p.display_width, p.display_height), (360, 640))
        self.assertGreater(p.duration, 1.0)

    def test_render_dual_focus_with_captions_progress_and_template(self) -> None:
        job_work = self.work_root / "job_cut_options"
        out_dir = self.out_root / "cut_options"
        job_work.mkdir(parents=True, exist_ok=True)
        (job_work / "transcript.json").write_text(
            json.dumps(
                {
                    "language": "en",
                    "segments": [
                        {
                            "start": 0.0,
                            "end": 1.8,
                            "text": "Watch this dual focus reaction.",
                            "words": [
                                {"w": "Watch", "start": 0.0, "end": 0.4},
                                {"w": "this", "start": 0.4, "end": 0.8},
                                {"w": "dual", "start": 0.8, "end": 1.2},
                                {"w": "reaction", "start": 1.2, "end": 1.7},
                            ],
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

        cfg = _base_settings()
        manifest = render_dual_focus_video(
            self.quadrant_video,
            out_dir,
            cfg,
            job_id="job_cut_options",
            work_dir=job_work,
            encoder="libx264",
            loudnorm=True,
            captions=True,
            caption_style="mint_pop",
            hook_overlay=True,
            progress_bar=True,
            template="x",
            template_display_name="Speedy",
            template_handle="@speedy",
        )
        clip = manifest["clips"][0]
        self.assertTrue(clip["captions"])
        self.assertEqual(clip["caption_style"], "mint_pop")
        self.assertTrue(clip["hook_overlay"])
        self.assertTrue(clip["progress_bar"])
        self.assertEqual(clip["template"], "x")
        out_file = pathlib.Path(clip["file"])
        self.assertTrue(out_file.exists())
        p = probe_display_video(out_file)
        self.assertEqual((p.display_width, p.display_height), (360, 640))

    def test_run_pipeline_dual_focus_ai_clips(self) -> None:
        vid_6s = self.work_root / "quadrant_6s.mp4"
        self._make_quadrant_video(vid_6s, width=640, height=360, duration=6.0, with_audio=True)

        class _MockTranscriber:
            def transcribe(self, wav: pathlib.Path, work_dir: pathlib.Path) -> Dict[str, Any]:
                return {
                    "language": "en",
                    "segments": [
                        {
                            "start": 0.0,
                            "end": 3.0,
                            "text": "First insane clip moment happens here.",
                            "words": [
                                {"w": "First", "start": 0.1, "end": 0.6},
                                {"w": "insane", "start": 0.6, "end": 1.2},
                                {"w": "clip", "start": 1.2, "end": 1.8},
                                {"w": "here", "start": 1.8, "end": 2.4},
                            ],
                        },
                        {
                            "start": 3.0,
                            "end": 6.0,
                            "text": "Second viral reaction moment right after.",
                            "words": [
                                {"w": "Second", "start": 3.1, "end": 3.6},
                                {"w": "viral", "start": 3.6, "end": 4.2},
                                {"w": "reaction", "start": 4.2, "end": 5.0},
                                {"w": "after", "start": 5.0, "end": 5.6},
                            ],
                        },
                    ],
                }

        class _MockLLM:
            tokens_used = 42

            def complete_json(self, prompt: str, tier: str = "strong") -> Dict[str, Any]:
                if tier == "fast":
                    return {"scores": [{"id": 0, "score": 94}, {"id": 1, "score": 88}]}
                return {
                    "score": 93,
                    "hook": "Unbelievable GTA 6 Reaction",
                    "title": "Unbelievable Reaction",
                    "reason": "Strong opening reaction.",
                }

        cfg = _base_settings(trim={"start": 0.1, "end": 1.5})
        work_dir = self.work_root / "pipeline_df_work"
        out_dir = self.out_root / "pipeline_df_out"
        test_settings = Settings(
            min_clip_duration=2,
            max_clip_duration=6,
            shortlist=3,
            skip_videos_under_sec=1,
        )
        manifest = run_pipeline(
            source=str(vid_6s),
            n_clips=2,
            vertical=True,
            captions=True,
            work_dir=work_dir,
            output_dir=out_dir,
            app_settings=test_settings,
            transcriber=_MockTranscriber(),
            llm=_MockLLM(),
            caption_style="bold_pop",
            layout="dual_focus",
            seo=False,
            encoder="libx264",
            progress_bar=True,
            hook_overlay=True,
            dual_focus_settings=cfg,
        )

        self.assertEqual(manifest.get("mode"), "dual_focus")
        self.assertGreaterEqual(manifest["clips_exported"], 1)
        first_clip = manifest["clips"][0]
        self.assertEqual(first_clip["layout"], "dual_focus:stacked")
        self.assertNotIn("trim", first_clip["dual_focus_settings"])
        out_file = pathlib.Path(first_clip["file"])
        self.assertTrue(out_file.exists())
        p = probe_display_video(out_file)
        self.assertEqual((p.display_width, p.display_height), (360, 640))


if __name__ == "__main__":
    unittest.main()
