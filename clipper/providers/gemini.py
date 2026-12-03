"""
Google AI Studio (Gemini) API provider implementation for LLM completions.
Supports standard AIza keys as well as AQ.* auth keys via the native x-goog-api-key header.
"""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, List

import requests

from ..config import Settings
from .base import parse_json
from .retry import with_retry

logger = logging.getLogger(__name__)

DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_GEMINI_FAST_MODEL = "gemini-3.5-flash-lite"
DEFAULT_GEMINI_STRONG_MODEL = "gemini-3-flash-preview"
FALLBACK_GEMINI_MODELS = (
    "gemini-3.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-flash-lite-latest",
    "gemini-3.8-flash",
    "gemini-flash-latest",
)


class GeminiRetryableError(RuntimeError):
    """Transient Gemini API error suitable for automatic retry."""


class _GeminiModelNotFoundError(RuntimeError):
    """Raised when a configured Gemini model identifier returns 404."""


class _GeminiJsonModeError(RuntimeError):
    """Raised when strict application/json responseMimeType is rejected with HTTP 400."""


def _normalize_model_id(model: str) -> str:
    cleaned = (model or "").strip()
    if cleaned.startswith("models/"):
        cleaned = cleaned[len("models/") :]
    return cleaned


def _extract_error_message(resp: requests.Response) -> str:
    err_text = resp.text
    try:
        err_json = resp.json()
        err = err_json.get("error")
        if isinstance(err, dict):
            msg = err.get("message") or err.get("status")
            if msg:
                return str(msg)
        if err is not None:
            return str(err)
    except Exception:
        pass
    return err_text


def _extract_candidate_text(data: Dict[str, Any]) -> str:
    candidates = data.get("candidates")
    if not isinstance(candidates, list) or not candidates:
        feedback = data.get("promptFeedback")
        raise ValueError(f"Gemini response missing 'candidates': {feedback or data}")

    first = candidates[0] if isinstance(candidates[0], dict) else {}
    content = first.get("content") if isinstance(first.get("content"), dict) else {}
    parts = content.get("parts") if isinstance(content.get("parts"), list) else []

    # Gemini thinking models can emit thought parts alongside the final answer.
    answer_parts = [
        str(part["text"])
        for part in parts
        if isinstance(part, dict) and not part.get("thought") and part.get("text")
    ]
    if not answer_parts:
        answer_parts = [
            str(part["text"])
            for part in parts
            if isinstance(part, dict) and part.get("text")
        ]

    text = "\n".join(answer_parts).strip()
    if not text:
        finish_reason = first.get("finishReason", "unknown")
        raise ValueError(f"Gemini returned empty candidate text (finishReason={finish_reason}).")
    return text


class GeminiLLM:
    """LLM client communicating with Google AI Studio's native Gemini REST API."""

    def __init__(self, s: Settings) -> None:
        self.s = s
        api_key = (
            self.s.gemini_api_key
            or os.getenv("GEMINI_API_KEY", "")
            or os.getenv("GOOGLE_AI_STUDIO_API_KEY", "")
        ).strip()
        if not api_key:
            raise ValueError(
                "GEMINI_API_KEY environment variable is required when using the Gemini provider."
            )
        self.api_key: str = api_key
        self.model_override: str = _normalize_model_id(
            self.s.gemini_model or os.getenv("GEMINI_MODEL", "")
        )
        self.fast_model: str = _normalize_model_id(
            self.s.gemini_fast or os.getenv("GEMINI_FAST_MODEL", DEFAULT_GEMINI_FAST_MODEL)
        ) or DEFAULT_GEMINI_FAST_MODEL
        self.strong_model: str = _normalize_model_id(
            self.s.gemini_strong or os.getenv("GEMINI_STRONG_MODEL", DEFAULT_GEMINI_STRONG_MODEL)
        ) or DEFAULT_GEMINI_STRONG_MODEL
        self.base_url: str = (
            self.s.gemini_base_url or os.getenv("GEMINI_BASE_URL", DEFAULT_GEMINI_BASE_URL)
        ).rstrip("/")
        self.tokens_used: int = 0
        self._retryable_errors = (
            GeminiRetryableError,
            requests.exceptions.ConnectionError,
            requests.exceptions.Timeout,
        )

    def _select_model(self, tier: str) -> str:
        if self.model_override:
            return self.model_override
        return self.fast_model if tier == "fast" else self.strong_model

    def _post_generate(
        self, model: str, prompt: str, *, use_json_mime: bool = True
    ) -> Dict[str, Any]:
        model_id = _normalize_model_id(model)
        url = f"{self.base_url}/models/{model_id}:generateContent"
        headers = {
            "x-goog-api-key": self.api_key,
            "Content-Type": "application/json",
        }
        generation_config: Dict[str, Any] = {
            "temperature": 0.2,
            "maxOutputTokens": 8192,
        }
        if use_json_mime:
            generation_config["responseMimeType"] = "application/json"

        payload = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": generation_config,
        }

        try:
            resp = requests.post(url, headers=headers, json=payload, timeout=60.0)
        except (requests.exceptions.ConnectionError, requests.exceptions.Timeout) as net_err:
            raise GeminiRetryableError(f"Network error contacting Gemini API: {net_err}") from net_err

        if resp.status_code == 200:
            return resp.json()

        err_text = _extract_error_message(resp)
        if resp.status_code in (429, 500, 502, 503, 504):
            raise GeminiRetryableError(
                f"Gemini API transient error ({resp.status_code}): {err_text}"
            )
        if resp.status_code == 404:
            raise _GeminiModelNotFoundError(
                f"Gemini model {model_id!r} not found (404): {err_text}"
            )
        if resp.status_code == 400 and use_json_mime and any(
            hint in err_text.lower() for hint in ("responsemimetype", "json", "mime")
        ):
            raise _GeminiJsonModeError(err_text)

        raise RuntimeError(f"Gemini API failed with status {resp.status_code}: {err_text}")

    def _request_with_model_fallbacks(self, model: str, prompt: str) -> Dict[str, Any]:
        def attempt(target_model: str) -> Dict[str, Any]:
            try:
                return self._post_generate(target_model, prompt, use_json_mime=True)
            except _GeminiJsonModeError as json_err:
                logger.warning(
                    "[gemini] JSON MIME mode rejected on %r (%s); retrying as plain JSON prompt.",
                    target_model,
                    json_err,
                )
                plain_prompt = (
                    f"{prompt}\n\nIMPORTANT: Output ONLY a raw valid JSON object with no markdown or extra commentary."
                )
                return self._post_generate(target_model, plain_prompt, use_json_mime=False)

        current_model = model

        def call_primary() -> Dict[str, Any]:
            nonlocal current_model
            try:
                return attempt(current_model)
            except _GeminiModelNotFoundError as not_found:
                last_retry_err: GeminiRetryableError | None = None
                for fb in FALLBACK_GEMINI_MODELS:
                    if _normalize_model_id(fb) == _normalize_model_id(current_model):
                        continue
                    try:
                        logger.warning(
                            "[gemini] Model %r unavailable (%s); falling back to %r.",
                            current_model,
                            not_found,
                            fb,
                        )
                        current_model = fb
                        return attempt(fb)
                    except _GeminiModelNotFoundError:
                        continue
                    except GeminiRetryableError as retry_err:
                        last_retry_err = retry_err
                        continue
                if last_retry_err is not None:
                    raise last_retry_err
                raise RuntimeError(str(not_found)) from not_found

        try:
            return with_retry(call_primary, retries=5, retry_on=self._retryable_errors)
        except GeminiRetryableError:
            # If the unpinned strong tier hits transient limits, try the faster Flash model once.
            if not self.model_override and _normalize_model_id(model) != _normalize_model_id(self.fast_model):
                logger.warning(
                    "[gemini] Strong model %r exhausted retries; falling back to fast model %r.",
                    model,
                    self.fast_model,
                )
                return with_retry(
                    lambda: attempt(self.fast_model),
                    retries=2,
                    retry_on=self._retryable_errors,
                )
            raise

    def complete_json(self, prompt: str, tier: str = "strong") -> Dict[str, Any]:
        """Request JSON completion from Google AI Studio using configured tier or selected model."""
        model = self._select_model(tier)
        data = self._request_with_model_fallbacks(model, prompt)

        usage = data.get("usageMetadata")
        if isinstance(usage, dict) and "totalTokenCount" in usage:
            self.tokens_used += int(usage["totalTokenCount"])

        content = _extract_candidate_text(data)
        return parse_json(content)
