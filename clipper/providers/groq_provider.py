"""
Groq API provider implementation for hosted Whisper STT and LLM scoring.
"""

from __future__ import annotations

import logging
import os
import pathlib
import subprocess
from typing import Any, Dict, List, Optional

from ..config import Settings
from .base import parse_json
from .retry import with_retry

logger = logging.getLogger(__name__)


class GroqTranscriber:
    """Chunked audio transcription using Groq hosted Whisper."""

    def __init__(self, s: Settings) -> None:
        self.s = s
        api_key = self.s.groq_api_key or os.getenv("GROQ_API_KEY", "")
        if not api_key:
            raise ValueError(
                "GROQ_API_KEY environment variable is required when using the Groq provider."
            )

        try:
            from groq import Groq
            import groq

            # Generous 180s timeout so large network uploads don't abort prematurely
            self.client = Groq(api_key=api_key, timeout=180.0)
            self._retryable_errors = (
                groq.RateLimitError,
                groq.APIConnectionError,
                groq.InternalServerError,
                groq.APITimeoutError,
            )
        except ImportError as exc:
            raise ImportError(
                "groq package is not installed. Install via `pip install groq`."
            ) from exc

    @staticmethod
    def _get_duration(path: pathlib.Path) -> float:
        """Query accurate media duration using ffprobe."""
        try:
            cmd = [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(path),
            ]
            res = subprocess.run(cmd, capture_output=True, text=True, check=True)
            return float(res.stdout.strip())
        except Exception:
            return 0.0

    def _split(self, wav: pathlib.Path, out_dir: pathlib.Path) -> List[Tuple[pathlib.Path, float]]:
        """
        Split audio file into lightweight chunks (default <= 180s) using ffmpeg.
        Encodes to 96kbps MP3 so chunks are ~2 MB each (vs 19 MB uncompressed WAV),
        preventing HTTP request timeouts and fitting safely under Groq's 25 MB limit.
        """
        out_dir.mkdir(parents=True, exist_ok=True)
        for old in out_dir.glob("chunk_*.*"):
            try:
                old.unlink()
            except OSError:
                pass

        chunk_len = min(int(self.s.chunk_seconds or 180), 180)
        mp3_cmd = [
            "ffmpeg",
            "-y",
            "-i",
            str(wav),
            "-f",
            "segment",
            "-segment_time",
            str(chunk_len),
            "-c:a",
            "libmp3lame",
            "-b:a",
            "96k",
            str(out_dir / "chunk_%03d.mp3"),
        ]
        result = subprocess.run(mp3_cmd, capture_output=True, text=True)
        chunks = sorted(out_dir.glob("chunk_*.mp3"))

        # Fallback to stream-copied WAV if MP3 encoder is unavailable
        if result.returncode != 0 or not chunks:
            logger.warning("[groq_stt] MP3 segmenting failed; falling back to WAV chunks.")
            wav_cmd = [
                "ffmpeg",
                "-y",
                "-i",
                str(wav),
                "-f",
                "segment",
                "-segment_time",
                str(chunk_len),
                "-c",
                "copy",
                str(out_dir / "chunk_%03d.wav"),
            ]
            subprocess.run(wav_cmd, capture_output=True, text=True)
            chunks = sorted(out_dir.glob("chunk_*.wav"))

        if not chunks:
            chunks = [wav]

        chunk_items: List[Tuple[pathlib.Path, float, float]] = []
        for idx, c in enumerate(chunks):
            dur = self._get_duration(c) or float(chunk_len)
            start_offset = float(idx * chunk_len)
            chunk_items.append((c, start_offset, dur))
        return chunk_items

    def _transcribe_chunk(self, path: pathlib.Path) -> Dict[str, Any]:
        """Transcribe an individual audio chunk file via Groq."""
        def call():
            with open(path, "rb") as f:
                return self.client.audio.transcriptions.create(
                    file=(path.name, f.read()),
                    model=self.s.groq_stt_model,
                    response_format="verbose_json",
                    timestamp_granularities=["word", "segment"],
                    temperature=0.0,
                )

        res = with_retry(call, retries=5, retry_on=self._retryable_errors)
        if hasattr(res, "model_dump"):
            return res.model_dump()
        if isinstance(res, dict):
            return res
        return dict(res)

    def transcribe(
        self,
        wav: pathlib.Path,
        work_dir: pathlib.Path,
        progress_cb: Optional[Any] = None,
    ) -> Dict[str, Any]:
        """Transcribe full audio file with chunk-offset correction and real progress reporting."""
        chunk_items = self._split(wav, pathlib.Path(work_dir) / "chunks")
        all_segments: List[Dict[str, Any]] = []
        detected_language: Optional[str] = None
        current_offset = 0.0

        for idx, (chunk, start_offset, duration) in enumerate(chunk_items):
            current_offset = start_offset
            if progress_cb:
                try:
                    progress_cb(idx + 1, len(chunk_items))
                except Exception:
                    pass
            logger.info(
                "[groq_stt] Transcribing chunk %d/%d (%s, offset: %.1fs, %.1fs)...",
                idx + 1,
                len(chunk_items),
                chunk.name,
                current_offset,
                duration,
            )
            data = self._transcribe_chunk(chunk)
            if not detected_language and data.get("language"):
                detected_language = data.get("language")

            chunk_words: List[Dict[str, Any]] = []
            for w in data.get("words") or []:
                chunk_words.append(
                    {
                        "w": w.get("word", "").strip(),
                        "start": float(w.get("start", 0.0)) + current_offset,
                        "end": float(w.get("end", 0.0)) + current_offset,
                    }
                )

            for seg in data.get("segments") or []:
                s0 = float(seg.get("start", 0.0)) + current_offset
                s1 = float(seg.get("end", 0.0)) + current_offset
                seg_words = [
                    w
                    for w in chunk_words
                    if s0 - 0.05 <= (w["start"] + w["end"]) / 2.0 < s1 + 0.05
                ]
                all_segments.append(
                    {
                        "start": s0,
                        "end": s1,
                        "text": seg.get("text", "").strip(),
                        "words": seg_words,
                    }
                )

        return {
            "language": detected_language or "en",
            "segments": all_segments,
        }


class GroqLLM:
    """LLM client powered by Groq API with automatic model fallback."""

    def __init__(self, s: Settings) -> None:
        self.s = s
        api_key = self.s.groq_api_key or os.getenv("GROQ_API_KEY", "")
        if not api_key:
            raise ValueError(
                "GROQ_API_KEY environment variable is required when using the Groq provider."
            )

        try:
            from groq import Groq
            import groq

            self.client = Groq(api_key=api_key)
            self._retryable_errors = (
                groq.RateLimitError,
                groq.APIConnectionError,
                groq.InternalServerError,
            )
            self._not_found_error = groq.NotFoundError
            self._bad_request_error = groq.BadRequestError
        except ImportError as exc:
            raise ImportError(
                "groq package is not installed. Install via `pip install groq`."
            ) from exc

        self.tokens_used: int = 0

    def _create_completion(self, model: str, prompt: str, *, use_json_format: bool = True):
        kwargs: Dict[str, Any] = {
            "model": model,
            "temperature": 0.2,
            "messages": [{"role": "user", "content": prompt}],
        }
        if use_json_format:
            kwargs["response_format"] = {"type": "json_object"}
        return self.client.chat.completions.create(**kwargs)

    def complete_json(self, prompt: str, tier: str = "strong") -> Dict[str, Any]:
        """Request JSON completion using fast or strong tier model with automatic fallback."""
        model = self.s.groq_fast if tier == "fast" else self.s.groq_strong

        def call():
            try:
                return self._create_completion(model, prompt, use_json_format=True)
            except self._bad_request_error as bad_req:
                # Some Groq reasoning/OSS models sporadically return json_validate_failed in strict
                # json_object mode; recover by requesting plain JSON text and parsing via parse_json().
                if "json_validate_failed" in str(bad_req) or "json" in str(bad_req).lower():
                    logger.warning(
                        "[groq] Strict JSON validation failed on %r (%s); retrying without response_format.",
                        model,
                        bad_req,
                    )
                    json_prompt = f"{prompt}\n\nIMPORTANT: Output ONLY a raw valid JSON object with no markdown or extra commentary."
                    try:
                        return self._create_completion(model, json_prompt, use_json_format=False)
                    except self._bad_request_error:
                        if model != self.s.groq_fast:
                            logger.warning("[groq] Retrying JSON request on fast model %r.", self.s.groq_fast)
                            return self._create_completion(self.s.groq_fast, json_prompt, use_json_format=False)
                raise
            except self._not_found_error:
                # If configured model is deprecated or not available, fallback to active Groq models
                fallbacks = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]
                for fb in fallbacks:
                    if fb == model:
                        continue
                    try:
                        logger.warning(
                            "[groq] Model %r not found; falling back to active model %r",
                            model,
                            fb,
                        )
                        return self._create_completion(fb, prompt, use_json_format=True)
                    except Exception:
                        continue
                raise

        resp = with_retry(call, retries=5, retry_on=self._retryable_errors)
        if getattr(resp, "usage", None) and hasattr(resp.usage, "total_tokens"):
            self.tokens_used += int(resp.usage.total_tokens)

        content = resp.choices[0].message.content
        return parse_json(content)
