"""
Unit tests for Google AI Studio (Gemini) provider integration, model selection, and Groq fallback.
"""

from __future__ import annotations

import unittest
from typing import Any, Dict
from unittest.mock import MagicMock, patch

from clipper.cli import _model_overrides
from clipper.config import Settings
from clipper.providers import ChainedFallbackLLM, get_llm, get_transcriber
from clipper.providers.gemini import GeminiLLM


class TestGeminiProvider(unittest.TestCase):
    def setUp(self) -> None:
        self.settings = Settings(
            gemini_api_key="AQ.test-google-ai-studio-key",
            gemini_fast="gemini-2.5-flash",
            gemini_strong="gemini-2.5-pro",
            gemini_model="",
            gemini_base_url="https://generativelanguage.googleapis.com/v1beta",
        )

    def test_missing_api_key_raises(self) -> None:
        empty_settings = Settings(gemini_api_key="")
        with patch.dict(
            "os.environ",
            {"GEMINI_API_KEY": "", "GOOGLE_AI_STUDIO_API_KEY": ""},
            clear=False,
        ):
            with self.assertRaises(ValueError):
                GeminiLLM(empty_settings)

    @patch("requests.post")
    def test_complete_json_uses_x_goog_api_key_and_strips_thought_parts(
        self, mock_post: MagicMock
    ) -> None:
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {
            "candidates": [
                {
                    "content": {
                        "parts": [
                            {"thought": True, "text": "Internal reasoning should be ignored."},
                            {"text": '{"score": 92, "hook": "Watch until the reveal"}'},
                        ]
                    },
                    "finishReason": "STOP",
                }
            ],
            "usageMetadata": {"totalTokenCount": 55},
        }
        mock_post.return_value = mock_resp

        llm = GeminiLLM(self.settings)
        out = llm.complete_json("Score this clip", tier="fast")

        self.assertEqual(out["score"], 92)
        self.assertEqual(out["hook"], "Watch until the reveal")
        self.assertEqual(llm.tokens_used, 55)

        args, kwargs = mock_post.call_args
        self.assertEqual(
            args[0],
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
        )
        self.assertEqual(kwargs["headers"]["x-goog-api-key"], "AQ.test-google-ai-studio-key")
        self.assertNotIn("Authorization", kwargs["headers"])
        self.assertEqual(
            kwargs["json"]["generationConfig"]["responseMimeType"],
            "application/json",
        )

    @patch("requests.post")
    def test_strong_tier_and_explicit_model_override(self, mock_post: MagicMock) -> None:
        mock_resp = MagicMock()
        mock_resp.status_code = 200
        mock_resp.json.return_value = {
            "candidates": [{"content": {"parts": [{"text": '{"ok": true}'}]}}],
            "usageMetadata": {"totalTokenCount": 12},
        }
        mock_post.return_value = mock_resp

        # Default strong tier selects gemini-2.5-pro
        strong_llm = GeminiLLM(self.settings)
        strong_llm.complete_json("Rank candidates", tier="strong")
        self.assertIn(
            "/models/gemini-2.5-pro:generateContent",
            mock_post.call_args.args[0],
        )

        # Explicit model override (including models/ prefix normalization) applies to both tiers
        pinned_settings = Settings(
            gemini_api_key="AQ.test-key",
            gemini_model="models/gemini-3-flash-preview",
            gemini_fast="gemini-2.5-flash",
            gemini_strong="gemini-2.5-pro",
        )
        pinned_llm = GeminiLLM(pinned_settings)
        pinned_llm.complete_json("Screen batch", tier="fast")
        self.assertIn(
            "/models/gemini-3-flash-preview:generateContent",
            mock_post.call_args.args[0],
        )

    @patch("requests.post")
    def test_retry_on_rate_limit_then_recover(self, mock_post: MagicMock) -> None:
        err_resp = MagicMock()
        err_resp.status_code = 429
        err_resp.text = "Resource exhausted"
        err_resp.json.return_value = {"error": {"code": 429, "message": "Quota exceeded"}}

        ok_resp = MagicMock()
        ok_resp.status_code = 200
        ok_resp.json.return_value = {
            "candidates": [{"content": {"parts": [{"text": '{"recovered": true}'}]}}],
            "usageMetadata": {"totalTokenCount": 10},
        }
        mock_post.side_effect = [err_resp, ok_resp]

        llm = GeminiLLM(self.settings)
        with patch("time.sleep"):
            out = llm.complete_json("Retry test", tier="fast")

        self.assertEqual(out, {"recovered": True})
        self.assertEqual(mock_post.call_count, 2)

    @patch("requests.post")
    def test_fatal_403_does_not_retry_endlessly(self, mock_post: MagicMock) -> None:
        resp = MagicMock()
        resp.status_code = 403
        resp.text = "Permission denied"
        resp.json.return_value = {"error": {"code": 403, "message": "Billing required"}}
        mock_post.return_value = resp

        llm = GeminiLLM(self.settings)
        with self.assertRaises(RuntimeError) as ctx:
            llm.complete_json("Test prompt", tier="fast")

        self.assertIn("403", str(ctx.exception))
        self.assertEqual(mock_post.call_count, 1)

    @patch("requests.post")
    def test_json_mime_400_retries_plain_json_prompt(self, mock_post: MagicMock) -> None:
        bad_resp = MagicMock()
        bad_resp.status_code = 400
        bad_resp.text = "JSON mode responseMimeType is not enabled for this model"
        bad_resp.json.return_value = {
            "error": {"code": 400, "message": "JSON mode responseMimeType is not enabled"}
        }

        ok_resp = MagicMock()
        ok_resp.status_code = 200
        ok_resp.json.return_value = {
            "candidates": [{"content": {"parts": [{"text": '```json\n{"title": "Clip"}\n```'}]}}],
        }
        mock_post.side_effect = [bad_resp, ok_resp]

        llm = GeminiLLM(self.settings)
        out = llm.complete_json("Return title", tier="fast")
        self.assertEqual(out, {"title": "Clip"})
        self.assertEqual(mock_post.call_count, 2)
        self.assertIn("responseMimeType", mock_post.call_args_list[0].kwargs["json"]["generationConfig"])
        self.assertNotIn("responseMimeType", mock_post.call_args_list[1].kwargs["json"]["generationConfig"])

    @patch("requests.post")
    def test_404_model_falls_back_to_active_gemini_model(self, mock_post: MagicMock) -> None:
        not_found = MagicMock()
        not_found.status_code = 404
        not_found.text = "Model not found"
        not_found.json.return_value = {"error": {"code": 404, "message": "Model not found"}}

        ok_resp = MagicMock()
        ok_resp.status_code = 200
        ok_resp.json.return_value = {
            "candidates": [{"content": {"parts": [{"text": '{"fallback": "flash"}'}]}}],
        }
        mock_post.side_effect = [not_found, ok_resp]

        pinned = Settings(gemini_api_key="AQ.test-key", gemini_model="gemini-deprecated-model")
        llm = GeminiLLM(pinned)
        out = llm.complete_json("Score", tier="strong")
        self.assertEqual(out, {"fallback": "flash"})
        self.assertIn("/models/gemini-3.5-flash-lite:generateContent", mock_post.call_args_list[1].args[0])

    @patch("clipper.providers.openrouter.OpenRouterLLM")
    @patch("clipper.providers.gemini.GeminiLLM")
    @patch("clipper.providers.groq_provider.GroqLLM")
    def test_get_llm_groq_falls_back_to_gemini_then_openrouter(
        self,
        mock_groq_cls: MagicMock,
        mock_gemini_cls: MagicMock,
        mock_or_cls: MagicMock,
    ) -> None:
        mock_groq = MagicMock()
        mock_groq.complete_json.side_effect = RuntimeError("Groq rate limit exceeded")
        mock_gemini = MagicMock()
        mock_gemini.complete_json.return_value = {"score": 91, "provider": "gemini"}
        mock_gemini.tokens_used = 33
        mock_or = MagicMock()

        mock_groq_cls.return_value = mock_groq
        mock_gemini_cls.return_value = mock_gemini
        mock_or_cls.return_value = mock_or

        s = Settings(
            llm_provider="groq",
            groq_api_key="mock-groq-key",
            gemini_api_key="AQ.mock-gemini-key",
            openrouter_api_key="mock-or-key",
            fallback_to_local=False,
        )

        llm = get_llm(s)
        self.assertIsInstance(llm, ChainedFallbackLLM)
        names = [name for name, _ in llm.chain]
        self.assertEqual(names, ["groq", "gemini", "openrouter"])

        res = llm.complete_json("Evaluate candidates")
        self.assertEqual(res["provider"], "gemini")
        self.assertEqual(res["score"], 91)
        mock_or.complete_json.assert_not_called()

    @patch("clipper.providers.openrouter.OpenRouterLLM")
    @patch("clipper.providers.groq_provider.GroqLLM")
    @patch("clipper.providers.gemini.GeminiLLM")
    def test_get_llm_gemini_primary_chain(
        self,
        mock_gemini_cls: MagicMock,
        mock_groq_cls: MagicMock,
        mock_or_cls: MagicMock,
    ) -> None:
        mock_gemini_cls.return_value = MagicMock()
        mock_groq_cls.return_value = MagicMock()
        mock_or_cls.return_value = MagicMock()

        s = Settings(
            llm_provider="gemini",
            gemini_api_key="AQ.mock-gemini-key",
            groq_api_key="mock-groq-key",
            openrouter_api_key="mock-or-key",
            fallback_to_local=False,
        )

        llm = get_llm(s)
        self.assertIsInstance(llm, ChainedFallbackLLM)
        names = [name for name, _ in llm.chain]
        self.assertEqual(names, ["gemini", "groq", "openrouter"])

    @patch("clipper.providers.groq_provider.GroqTranscriber")
    def test_get_transcriber_gemini_delegates_to_groq_when_key_present(
        self, mock_groq_stt: MagicMock
    ) -> None:
        mock_instance = MagicMock()
        mock_groq_stt.return_value = mock_instance

        s = Settings(
            stt_provider="gemini",
            groq_api_key="valid-groq-key",
            fallback_to_local=False,
        )
        t = get_transcriber(s)
        self.assertEqual(t, mock_instance)

    def test_cli_model_overrides_maps_gemini_model(self) -> None:
        self.assertEqual(
            _model_overrides("gemini", "gemini-2.5-flash"),
            {"gemini_model": "gemini-2.5-flash"},
        )
        custom = Settings.create_custom(provider="gemini", **_model_overrides("gemini", "gemini-2.5-pro"))
        self.assertEqual(custom.provider, "gemini")
        self.assertEqual(custom.llm_provider, "gemini")
        self.assertEqual(custom.gemini_model, "gemini-2.5-pro")


if __name__ == "__main__":
    unittest.main()
