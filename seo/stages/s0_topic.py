"""Stage S0: Topic extraction from clip transcript and parent video context."""

from __future__ import annotations

import logging
from typing import Any, Dict, List

from clipper.seo_grounding import (
    content_tokens,
    extract_topic_phrases,
    extract_video_context,
)

logger = logging.getLogger(__name__)

S0_PROMPT_TEMPLATE = """You analyse a short video clip together with its parent video metadata. Return ONLY JSON:
{{
  "main_topic": "<2-5 words naming the real subject>",
  "one_line_summary": "<max 140 chars, factual description of what happens in this clip>",
  "entities": ["people, movies, shows, brands, characters, places named in the clip or parent title"],
  "seed_keywords": ["5-8 real search phrases a viewer would type to find this clip"],
  "category": "<one of: gaming, tech, education, entertainment, news, sports, music, lifestyle, business, other>",
  "audience": "<who this is for, 1 line>",
  "language": "{language}",
  "geo": "{geo}",
  "hook": "<the single most compelling spoken line or premise in the clip>"
}}
Use only facts grounded in the parent video info and clip transcript. Never invent names or claims.

Parent video title: {source_title}
Parent channel: {source_channel}
Parent categories: {source_categories}
Parent description: {source_description}
Clip title hint: {clip_title}
Clip hook hint: {clip_hook}
Transcript:
\"\"\"{transcript}\"\"\"
"""

VALID_CATEGORIES = {
    "gaming", "tech", "education", "entertainment", "news",
    "sports", "music", "lifestyle", "business", "other",
}


def _heuristic_topic_extraction(
    clip: Dict[str, Any],
    transcript_text: str,
    geo: str = "IN",
    language: str = "en",
) -> Dict[str, Any]:
    """Deterministic grounded topic extractor when LLM is unavailable."""
    ctx = extract_video_context(clip, transcript_text, language=language or "en")
    phrases = extract_topic_phrases(ctx.transcript_text, context=ctx, n=12)
    top_words = content_tokens(f"{ctx.clean_source_title} {ctx.transcript_text}", include_weak=False)[:8]

    if ctx.entities and len(ctx.entities[0].split()) <= 4:
        main_topic = ctx.entities[0]
    elif ctx.clean_source_title:
        main_topic = " ".join(ctx.clean_source_title.split()[:4])
    elif phrases:
        main_topic = phrases[0]
    elif ctx.clip_title:
        main_topic = " ".join(ctx.clip_title.split()[:4])
    elif top_words:
        main_topic = " ".join(top_words[:3])
    else:
        main_topic = "video clip"

    seed_keywords: List[str] = []
    for cand in [*phrases[:5], *ctx.entities[:3], main_topic]:
        clean = " ".join(str(cand).split()).strip()
        if clean and clean.lower() not in {s.lower() for s in seed_keywords}:
            seed_keywords.append(clean)
        if len(seed_keywords) >= 8:
            break

    summary = (
        ctx.clip_hook
        or (ctx.transcript_text.split(".")[0] if "." in ctx.transcript_text else ctx.transcript_text[:130])
        or ctx.clean_source_title
        or main_topic
    )[:140]

    return {
        "main_topic": main_topic[:60],
        "one_line_summary": summary,
        "entities": list(ctx.entities),
        "seed_keywords": seed_keywords or [main_topic],
        "category": ctx.category,
        "audience": f"Viewers interested in {main_topic}",
        "language": language or "en",
        "geo": geo or "IN",
        "hook": (ctx.clip_hook or summary)[:120],
        "source_title": ctx.clean_source_title or ctx.source_title,
        "source_description": ctx.source_description,
    }


def extract_topic(
    clip: Dict[str, Any],
    transcript_text: str,
    llm: Any = None,
    geo: str = "IN",
    language: str = "en",
) -> Dict[str, Any]:
    """Execute stage S0: Extract structured topic information from transcript + parent context."""
    clip = clip or {}
    if llm is None:
        return _heuristic_topic_extraction(clip, transcript_text, geo=geo, language=language)

    ctx = extract_video_context(clip, transcript_text, language=language or "en")
    prompt = S0_PROMPT_TEMPLATE.format(
        source_title=ctx.clean_source_title or ctx.source_title or "(Unknown)",
        source_channel=ctx.source_channel or "(Unknown)",
        source_categories=", ".join(ctx.source_categories) or "(None)",
        source_description=ctx.source_description or "(None)",
        clip_title=ctx.clip_title,
        clip_hook=ctx.clip_hook,
        transcript=ctx.transcript_text[:3500] or ctx.clean_source_title,
        language=language or "en",
        geo=geo or "IN",
    )

    try:
        data = llm.complete_json(prompt, tier="strong")
        if not isinstance(data, dict):
            raise ValueError("LLM returned non-dict output")

        main_topic = str(data.get("main_topic") or data.get("primary_keyword") or "").strip()
        if not main_topic:
            raise ValueError("Missing main_topic in LLM response")

        category = str(data.get("category") or ctx.category or "other").lower().strip()
        if category not in VALID_CATEGORIES:
            category = ctx.category

        summary = str(
            data.get("one_line_summary") or data.get("above_the_fold") or data.get("youtube_description") or ""
        )[:140]
        raw_entities = [str(e).strip() for e in (data.get("entities") or data.get("alternate_names") or []) if str(e).strip()]
        entities = list(dict.fromkeys([*raw_entities, *ctx.entities]))[:10]
        seeds = [str(s).strip() for s in (data.get("seed_keywords") or data.get("keywords") or []) if str(s).strip()]
        audience = str(data.get("audience") or f"Viewers interested in {main_topic}")[:120]
        hook = str(data.get("hook") or ctx.clip_hook or main_topic)[:120]
        lang = str(data.get("language") or language or "en").strip().lower()

        return {
            "main_topic": main_topic[:60],
            "one_line_summary": summary or ctx.clip_hook or main_topic,
            "entities": entities,
            "seed_keywords": seeds or [main_topic],
            "category": category,
            "audience": audience,
            "language": lang,
            "geo": geo,
            "hook": hook,
            "source_title": ctx.clean_source_title or ctx.source_title,
            "source_description": ctx.source_description,
        }
    except Exception as exc:
        logger.warning("[s0_topic] LLM topic extraction failed (%s); using heuristic.", exc)
        return _heuristic_topic_extraction(clip, transcript_text, geo=geo, language=language)
