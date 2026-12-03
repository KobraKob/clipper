"""
Configuration management for the Video Clipper application.
Reads environment variables with fallback defaults.
"""

from __future__ import annotations

import dataclasses
import os
from dataclasses import dataclass
from typing import Any, Optional
from dotenv import load_dotenv

# Load .env file if available
load_dotenv()


def _env(name: str, default: str) -> str:
    """Retrieve environment variable or fallback default value."""
    val = os.getenv(name)
    return val if val is not None and val != "" else default


def _env_bool(name: str, default: bool) -> bool:
    return _env(name, "true" if default else "false").lower() in ("true", "1", "yes", "on")


def _default_stt_provider() -> str:
    env_stt = os.getenv("STT_PROVIDER")
    if env_stt:
        return env_stt
    prov = os.getenv("PROVIDER", "local").lower().strip()
    if prov in ("openrouter", "gemini"):
        return "groq" if os.getenv("GROQ_API_KEY") else "local"
    return prov or "local"


@dataclass(frozen=True)
class Settings:
    """Application settings and runtime switches."""

    # Provider routing
    provider: str = _env("PROVIDER", "local")
    stt_provider: str = _default_stt_provider()
    llm_provider: str = _env("LLM_PROVIDER", _env("PROVIDER", "local"))
    fallback_to_local: bool = _env("FALLBACK_TO_LOCAL", "true").lower() in ("true", "1", "yes")

    # Local Whisper & Ollama
    whisper_model: str = _env("WHISPER_MODEL", "small")
    whisper_device: str = _env("WHISPER_DEVICE", "auto")
    whisper_compute: str = _env("WHISPER_COMPUTE", "auto")
    ollama_url: str = _env("OLLAMA_URL", "http://localhost:11434")
    ollama_fast: str = _env("OLLAMA_FAST_MODEL", "qwen2.5:3b-instruct")
    ollama_strong: str = _env("OLLAMA_STRONG_MODEL", "qwen2.5:7b-instruct")

    # Groq API
    groq_api_key: str = _env("GROQ_API_KEY", "")
    groq_stt_model: str = _env("GROQ_STT_MODEL", "whisper-large-v3-turbo")
    groq_fast: str = _env("GROQ_FAST_MODEL", "openai/gpt-oss-20b")
    groq_strong: str = _env("GROQ_STRONG_MODEL", "openai/gpt-oss-120b")
    chunk_seconds: int = int(_env("STT_CHUNK_SECONDS", "180"))

    # OpenRouter API (NVIDIA Nemotron 3 Ultra 550B)
    openrouter_api_key: str = _env("OPENROUTER_API_KEY", "")
    openrouter_model: str = _env("OPENROUTER_MODEL", "nvidia/nemotron-3-ultra-550b-a55b")
    openrouter_base_url: str = _env("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")

    # Google AI Studio (Gemini API)
    gemini_api_key: str = _env("GEMINI_API_KEY", _env("GOOGLE_AI_STUDIO_API_KEY", ""))
    gemini_model: str = _env("GEMINI_MODEL", "")
    gemini_fast: str = _env("GEMINI_FAST_MODEL", "gemini-3.5-flash-lite")
    gemini_strong: str = _env("GEMINI_STRONG_MODEL", "gemini-3-flash-preview")
    gemini_base_url: str = _env("GEMINI_BASE_URL", "https://generativelanguage.googleapis.com/v1beta")

    # Scoring & candidate constraints
    shortlist: int = int(_env("SHORTLIST", "10"))
    min_clip_duration: int = int(_env("MIN_CLIP_DURATION", "20"))
    max_clip_duration: int = int(_env("MAX_CLIP_DURATION", "60"))

    # ---- Replay-Peak Clip Selection ----
    clip_selection_mode: str = _env("CLIP_SELECTION_MODE", "hybrid")  # heatmap | llm | hybrid
    clips_per_video: int = int(_env("CLIPS_PER_VIDEO", "5"))
    clip_min_sec: float = float(_env("CLIP_MIN_SEC", "30.0"))
    clip_max_sec: float = float(_env("CLIP_MAX_SEC", "39.0"))
    fill_with_llm: bool = _env_bool("FILL_WITH_LLM", False)
    peak_min_value: float = float(_env("PEAK_MIN_VALUE", "0.55"))
    peak_min_contrast: float = float(_env("PEAK_MIN_CONTRAST", "0.15"))
    peak_edge_ignore_pct: float = float(_env("PEAK_EDGE_IGNORE_PCT", "3.0"))
    peak_min_gap_sec: float = float(_env("PEAK_MIN_GAP_SEC", "45.0"))
    peak_width_fraction: float = float(_env("PEAK_WIDTH_FRACTION", "0.6"))
    peak_setup_share: float = float(_env("PEAK_SETUP_SHARE", "0.65"))
    refine_if_bucket_sec: float = float(_env("REFINE_IF_BUCKET_SEC", "15.0"))
    w_heat: float = float(_env("W_HEAT", "0.5"))
    w_llm: float = float(_env("W_LLM", "0.35"))
    w_audio: float = float(_env("W_AUDIO", "0.15"))
    skip_videos_under_sec: float = float(_env("SKIP_VIDEOS_UNDER_SEC", "90.0"))
    clips_log_path: str = _env("CLIPS_LOG_PATH", "clips.jsonl")

    # ---- Source download quality (yt-dlp) ----
    min_source_height: int = int(_env("MIN_SOURCE_HEIGHT", "720"))
    max_source_height: int = int(_env("MAX_SOURCE_HEIGHT", "1080"))
    ytdlp_cookies_from_browser: str = _env("YTDLP_COOKIES_FROM_BROWSER", "")
    ytdlp_cookies_file: str = _env("YTDLP_COOKIES_FILE", "")
    ytdlp_force_ipv4: bool = _env_bool("YTDLP_FORCE_IPV4", False)
    ytdlp_proxy: str = _env("YTDLP_PROXY", "")
    ytdlp_socket_timeout: int = int(_env("YTDLP_SOCKET_TIMEOUT", "30"))
    ytdlp_retries: int = int(_env("YTDLP_RETRIES", "5"))

    # ---- Output / render ----
    out_width: int = int(_env("OUT_WIDTH", "1080"))
    out_height: int = int(_env("OUT_HEIGHT", "1920"))
    video_crf: int = int(_env("VIDEO_CRF", "21"))
    video_preset: str = _env("VIDEO_PRESET", "fast")
    layout: str = _env("LAYOUT", "fill")  # fill (face-tracked crop) | fit_blur (blurred backdrop)

    # ---- Hardware & Video Encoding (NVIDIA GPU NVENC / CPU) ----
    video_encoder: str = _env("VIDEO_ENCODER", "auto")  # auto | h264_nvenc | libx264 | h264_qsv
    nvenc_preset: str = _env("NVENC_PRESET", "p4")       # p1 to p7 (default p4)
    nvenc_cq: int = int(_env("NVENC_CQ", "22"))          # constant quality (default 22)
    cpu_preset: str = _env("CPU_PRESET", _env("VIDEO_PRESET", "fast"))
    cpu_crf: int = int(_env("CPU_CRF", _env("VIDEO_CRF", "21")))
    enable_encoder_fallback: bool = _env_bool("ENABLE_ENCODER_FALLBACK", True)

    # ---- Storage directories (Local & Deployed) ----
    outputs_dir: str = _env("OUTPUTS_DIR", "outputs")
    workdir_dir: str = _env("WORKDIR_DIR", "workdir")
    data_dir: str = _env("DATA_DIR", ".data")

    # ---- Captions ----
    caption_style: str = _env("CAPTION_STYLE", "bold_pop")
    caption_position: str = _env("CAPTION_POSITION", "")  # "" = style default | top | middle | bottom

    # ---- Metadata / SEO ----
    seo_enabled: bool = _env_bool("SEO_ENABLED", True)
    seo_language: str = _env("SEO_LANGUAGE", "English")
    seo_trend_region: str = _env("SEO_TREND_REGION", "IN")
    seo_credit_source: bool = _env_bool("SEO_CREDIT_SOURCE", True)

    # ---- Publishing ----
    youtube_client_secrets: str = _env("YOUTUBE_CLIENT_SECRETS", "credentials/youtube_client_secret.json")
    youtube_token_file: str = _env("YOUTUBE_TOKEN_FILE", "credentials/youtube_token.json")
    youtube_privacy: str = _env("YOUTUBE_PRIVACY", "private")  # private | unlisted | public
    youtube_category_id: str = _env("YOUTUBE_CATEGORY_ID", "22")
    instagram_access_token: str = _env("INSTAGRAM_ACCESS_TOKEN", "")
    instagram_user_id: str = _env("INSTAGRAM_USER_ID", "")
    instagram_flavor: str = _env("INSTAGRAM_FLAVOR", "facebook")  # facebook (resumable) | instagram (needs public URL)
    instagram_graph_version: str = _env("INSTAGRAM_GRAPH_VERSION", "v23.0")
    instagram_public_base_url: str = _env("INSTAGRAM_PUBLIC_BASE_URL", "")

    @classmethod
    def create_custom(
        cls,
        provider: Optional[str] = None,
        stt_provider: Optional[str] = None,
        llm_provider: Optional[str] = None,
        fallback_to_local: Optional[bool] = None,
        shortlist: Optional[int] = None,
        **overrides: Any,
    ) -> Settings:
        """Create a custom Settings instance with overrides (any Settings field may be passed by name)."""
        p = provider or _env("PROVIDER", "local")
        p_norm = p.lower().strip()
        default_stt = (
            "groq"
            if (p_norm in ("openrouter", "gemini") and bool(os.getenv("GROQ_API_KEY") or overrides.get("groq_api_key")))
            else ("local" if p_norm in ("openrouter", "gemini") else p)
        )
        base = cls(
            provider=p,
            stt_provider=stt_provider or (default_stt if provider else _default_stt_provider()),
            llm_provider=llm_provider or (p if provider else _env("LLM_PROVIDER", p)),
            fallback_to_local=(
                fallback_to_local
                if fallback_to_local is not None
                else (_env("FALLBACK_TO_LOCAL", "true").lower() in ("true", "1", "yes"))
            ),
            shortlist=shortlist if shortlist is not None else int(_env("SHORTLIST", "10")),
        )
        valid = {f.name for f in dataclasses.fields(cls)}
        unknown = set(overrides) - valid
        if unknown:
            raise TypeError(f"Unknown setting(s): {', '.join(sorted(unknown))}")
        changes = {k: v for k, v in overrides.items() if v is not None}
        return dataclasses.replace(base, **changes) if changes else base


settings = Settings()
