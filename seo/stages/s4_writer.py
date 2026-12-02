"""Stage S4: Video-grounded title and description writer with anti-slop judge."""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional, Tuple

from clipper.seo_grounding import (
    VideoContext,
    build_deterministic_description,
    build_deterministic_titles,
    content_tokens,
    extract_clean_sentences,
    extract_video_context,
    is_generic_slop,
    strip_leading_filler,
)

logger = logging.getLogger(__name__)

WRITER_PROMPT = """Write YouTube & Instagram metadata for ONE specific video clip.
Match the actual genre/format of the video (movie/trailer scene, tutorial, interview, news, gaming, etc.).
Ground EVERYTHING in the parent video info and clip transcript. Never invent facts, characters, or stats.

STRICTLY FORBIDDEN clichés:
- NEVER use "What Nobody Tells You", "The Secret Nobody Tells You", "The Hidden Mistake", "How X Impacts You", "Why Does X Matter Today", "3 X Rules You Must Know", "X Changes Everything We Know", "How X Really Works", "Key Breakdown", "Subscribe for daily insights", or "Subscribe for more high-impact shorts".
- NEVER include '#' characters inside titles or description_body.

Parent video title: {source_title}
Content category: {category}
Named entities: {entities}
Clip summary: {one_line_summary}
Hook line from clip: {hook}
Primary keyword: {primary_keyword}
Secondary keywords: {secondary_keywords}
Long-tail phrases: {longtail}
Clip transcript: {transcript_excerpt}
Web research context: {web_snippets}
Language: {language}

Return ONLY JSON:
{{
  "title_candidates": [
    "<Direct title: names the real subject/event from the video, 38-60 chars, no # or ALL CAPS>",
    "<Moment/Quote angle: standout spoken line or turning point in this clip, 38-60 chars>",
    "<Stakes/Question angle: genuine tension or question raised in this clip, 38-60 chars>",
    "<Contrast/Context angle: how this clip connects to the wider parent video, 38-60 chars>",
    "<Specific detail/number angle: concrete detail or line from the clip, 38-60 chars>"
  ],
  "description_body": "<1-2 concise natural sentences stating what happens in this clip and naming the real subject (~110-160 chars).\\n\\n2-3 truthful sentences summarizing the key lines or takeaways without filler or '#' symbols.>",
  "instagram_caption_body": "<Concise, engaging 1-2 sentence caption matching the video's tone. NO '#' symbols.>"
}}
"""


def _clean_title_candidate(
    cand: str,
    primary_kw: str,
    context: Optional[VideoContext] = None,
) -> str:
    """Normalize title candidate without forcing robotic prefixes onto already-grounded titles."""
    cleaned = re.sub(r"#\w+", "", str(cand or "")).strip()
    cleaned = re.sub(r"!{2,}", "", cleaned)
    cleaned = re.sub(r"\?{2,}", "?", cleaned)
    cleaned = " ".join(cleaned.split())
    cleaned = re.sub(r"^(?:uh+|um+|holy crap|crap|uh oh)[,\s]+", "", cleaned, flags=re.I).strip()
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]

    words = cleaned.split()
    fixed_words: List[str] = []
    for w in words:
        bare = w.strip(".,!?:;\"'()-")
        if bare.isupper() and len(bare) > 2 and bare not in {"AI", "API", "SEO", "ROI", "ETF", "GDP", "USD", "APR", "UFC", "NBA"}:
            fixed_words.append(w.capitalize())
        else:
            fixed_words.append(w)
    cleaned = " ".join(fixed_words).strip()

    if len(cleaned) > 100:
        cleaned = cleaned[:99].rsplit(" ", 1)[0]

    kw_words = content_tokens(primary_kw, include_weak=False) or [w.lower() for w in primary_kw.split() if len(w) > 2]
    first_few_words = " ".join(cleaned.split()[:6]).lower()
    has_kw = any(w in first_few_words for w in kw_words)
    has_entity = bool(context and any(e.lower() in cleaned[:60].lower() for e in context.entities if len(e) >= 3))
    if not has_kw and not has_entity and primary_kw:
        head = context.clean_source_title.split("|")[0].strip() if context and context.clean_source_title else ""
        norm_pk = re.sub(r"[^a-z0-9]+", "", primary_kw.lower())
        norm_head = re.sub(r"[^a-z0-9]+", "", head.lower())
        prefix = head if (head and len(head) <= 40 and (norm_pk in norm_head or norm_head in norm_pk)) else primary_kw.title()
        if norm_pk not in re.sub(r"[^a-z0-9]+", "", cleaned[:50].lower()):
            if len(prefix) + 2 + len(cleaned) <= 100:
                cleaned = f"{prefix}: {cleaned}"
            else:
                cleaned = f"{prefix}: {cleaned[: 96 - len(prefix)]}..."

    return cleaned[:100]


def _pad_title_alternatives(
    winner: str,
    alts: List[str],
    primary_kw: str,
    context: Optional[VideoContext] = None,
) -> List[str]:
    """Ensure exactly 4 unique, grounded, non-slop title alternatives."""
    result = list(alts)
    seen_keys = {re.sub(r"[^a-z0-9]+", "", winner.lower())}
    for item in result:
        seen_keys.add(re.sub(r"[^a-z0-9]+", "", item.lower()))

    if len(result) < 4:
        extra_pool: List[str] = []
        if context is not None:
            extra_pool.extend(d["title"] for d in build_deterministic_titles(context, primary_kw, max_len=60))
            for sent in extract_clean_sentences(context.transcript_text):
                clean_s = strip_leading_filler(sent)
                if 15 <= len(clean_s) <= 65:
                    extra_pool.append(clean_s.rstrip("."))
            head = context.clean_source_title.split("|")[0].strip() if context.clean_source_title else ""
            norm_pk = re.sub(r"[^a-z0-9]+", "", primary_kw.lower())
            norm_head = re.sub(r"[^a-z0-9]+", "", head.lower())
            if head and norm_pk and norm_pk not in norm_head and norm_head not in norm_pk:
                extra_pool.append(f"{head}: {primary_kw.title()}"[:65])
            if context.clip_hook and not is_generic_slop(context.clip_hook):
                cleaned_hooks = extract_clean_sentences(context.clip_hook)
                hook_cand = strip_leading_filler(cleaned_hooks[0] if cleaned_hooks else context.clip_hook)
                if hook_cand and not is_generic_slop(hook_cand):
                    extra_pool.append(hook_cand[:65])
        pk_t = primary_kw.title() if primary_kw else "Clip"
        extra_pool.extend([
            f"{pk_t} — Full Clip Highlight"[:65],
            f"Watch: {pk_t}"[:65],
            f"{pk_t} Explained"[:65],
            f"{pk_t} Breakdown"[:65],
        ])
        for cand in extra_pool:
            clean_c = _clean_title_candidate(cand, primary_kw, context=context)
            key = re.sub(r"[^a-z0-9]+", "", clean_c.lower())
            if clean_c and not is_generic_slop(clean_c) and key not in seen_keys:
                seen_keys.add(key)
                result.append(clean_c)
            if len(result) >= 4:
                break
    return result[:4]


def _judge_titles(
    candidates: List[str],
    primary_kw: str,
    context: Optional[VideoContext] = None,
) -> Tuple[str, List[str]]:
    """Score title candidates on relevance, clarity, natural length, and anti-slop quality."""
    kw_words = content_tokens(primary_kw, include_weak=False) or [w.lower() for w in primary_kw.split() if len(w) > 2]
    entities = [e.lower() for e in (context.entities if context else ())]

    scored: List[Tuple[float, str]] = []
    seen_keys: set[str] = set()
    for raw_cand in candidates:
        cand = re.sub(r"#\w+", "", str(raw_cand or "")).strip()
        cand = re.sub(r"^(?:uh+|um+|holy crap|crap|uh oh)[,\s]+", "", cand, flags=re.I).strip()
        if cand and cand[0].islower():
            cand = cand[0].upper() + cand[1:]
        if not cand:
            continue
        norm_key = re.sub(r"[^a-z0-9]+", "", cand.lower())
        if norm_key in seen_keys:
            continue
        seen_keys.add(norm_key)

        score = 0.0
        cand_len = len(cand)
        if 35 <= cand_len <= 62:
            score += 3.0
        elif 25 <= cand_len <= 80:
            score += 2.0
        elif cand_len <= 100:
            score += 1.0

        first_words = " ".join(cand.split()[:6]).lower()
        if any(w in first_words for w in kw_words):
            score += 3.5
        if any(e in cand.lower() for e in entities if len(e) >= 3):
            score += 2.5

        if any(p in cand for p in ("?", ":", "—", "|")):
            score += 1.0
        if "#" in cand:
            score -= 10.0
        if is_generic_slop(cand):
            score -= 25.0
        if len(re.findall(r"[\U00010000-\U0010ffff]", cand)) > 1:
            score -= 2.0

        scored.append((score, cand))

    scored.sort(key=lambda x: x[0], reverse=True)
    winner = scored[0][1] if scored else _clean_title_candidate(primary_kw.title(), primary_kw, context=context)
    alts = _pad_title_alternatives(winner, [item[1] for item in scored[1:5]], primary_kw, context=context)
    return winner, alts


def _llm_judge_titles(
    candidates: List[str],
    primary_kw: str,
    summary: str,
    llm: Any,
    source_title: str = "",
) -> Optional[Tuple[str, List[str]]]:
    """Call second LLM to rank non-slop title candidates on accuracy, specificity, and hook."""
    if not llm or len(candidates) < 2:
        return None

    cands_formatted = "\n".join(f"{idx}. {c}" for idx, c in enumerate(candidates, start=1))
    prompt = (
        "You are a senior YouTube editor. Rank these title candidates for a short video clip:\n"
        f"Parent video: {source_title or '(Unknown)'}\n"
        f"Clip summary: {summary}\n"
        f"Primary keyword: {primary_kw}\n"
        f"Candidates:\n{cands_formatted}\n\n"
        "Judge criteria:\n"
        "- Accuracy & specificity: reflects what actually happens in THIS clip and parent video\n"
        "- Natural phrasing: reject generic clickbait templates ('What Nobody Tells You', 'How X Impacts You', 'Changes Everything')\n"
        "- Mobile clarity: optimal 35-60 characters, hard max 100\n\n"
        "Return ONLY JSON: {\"winner_index\": 1, \"ranked_indices\": [1, 2, 3, 4, 5], \"reason\": \"...\"}"
    )

    try:
        data = llm.complete_json(prompt, tier="fast")
        if not isinstance(data, dict):
            return None
        ranked_indices = data.get("ranked_indices")
        if isinstance(ranked_indices, list) and len(ranked_indices) >= 2:
            ordered: List[str] = []
            for idx in ranked_indices:
                try:
                    i = int(idx) - 1
                    if 0 <= i < len(candidates) and candidates[i] not in ordered:
                        ordered.append(candidates[i])
                except (ValueError, TypeError):
                    continue
            for c in candidates:
                if c not in ordered:
                    ordered.append(c)
            if ordered:
                winner = ordered[0]
                alts = ordered[1:5]
                return winner, alts[:4]
    except Exception as exc:
        logger.debug("[s4_writer] LLM title judge error: %s", exc)

    return None


def _heuristic_writer(
    topic_data: Dict[str, Any],
    keywords_data: Dict[str, Any],
    source_url: Optional[str] = None,
    transcript_text: str = "",
) -> Dict[str, Any]:
    """Deterministic, video-grounded metadata writer when LLM is unavailable."""
    primary_kw = str(keywords_data.get("primary_keyword") or topic_data.get("main_topic") or "video clip")
    clip_stub = {
        "title": "",
        "hook": str(topic_data.get("hook") or ""),
        "source_title": str(topic_data.get("source_title") or ""),
        "source_description": str(topic_data.get("source_description") or ""),
        "source_categories": [str(topic_data.get("category") or "other")],
    }
    text = (transcript_text or str(topic_data.get("one_line_summary") or "")).strip()
    ctx = extract_video_context(clip_stub, text, language=str(topic_data.get("language") or "en"))

    det_variants = build_deterministic_titles(ctx, primary_kw, max_len=60)
    cands = [v["title"] for v in det_variants]
    # Add up to 2 extra distinct grounded angles from summary/entities so 4 alternatives stay unique
    summary = strip_leading_filler(str(topic_data.get("one_line_summary") or "").strip())
    if summary and summary not in cands and len(summary) <= 65 and not is_generic_slop(summary):
        cands.append(summary.rstrip("."))
    if ctx.clean_source_title:
        head = ctx.clean_source_title.split("|")[0].strip()
        norm_pk = re.sub(r"[^a-z0-9]+", "", primary_kw.lower())
        norm_head = re.sub(r"[^a-z0-9]+", "", head.lower())
        if head and norm_pk and norm_pk not in norm_head and norm_head not in norm_pk:
            extra = f"{head} — {primary_kw.title()}"[:65]
            if extra not in cands:
                cands.append(extra)

    winner, alts = _judge_titles(cands, primary_kw, context=ctx)
    secondary = keywords_data.get("secondary_keywords") or []

    full_desc = build_deterministic_description(
        context=ctx,
        primary_kw=primary_kw,
        keywords=[primary_kw, *secondary],
        chapters=[],
        source_url=source_url,
        credit_source=bool(source_url),
        bottom_hashtags=[],
    )
    # Remove any empty Chapters section since S6 handles packaging
    desc_body = re.sub(r"\n\nChapters:\s*$", "", full_desc).strip()
    ig_caption = desc_body.split("\n\n")[0]

    return {
        "title": winner,
        "title_alternatives": alts[:4],
        "description_body": desc_body,
        "instagram_caption_body": ig_caption,
    }


def write_metadata(
    topic_data: Dict[str, Any],
    keywords_data: Dict[str, Any],
    research_data: Dict[str, Any],
    llm: Any = None,
    source_url: Optional[str] = None,
    validation_errors: Optional[List[str]] = None,
    transcript_text: str = "",
) -> Dict[str, Any]:
    """Execute stage S4: Generate video-grounded title candidates, judge winner, and write description."""
    primary_kw = str(keywords_data.get("primary_keyword") or topic_data.get("main_topic") or "")

    if llm is None:
        return _heuristic_writer(topic_data, keywords_data, source_url, transcript_text=transcript_text)

    clip_stub = {
        "title": "",
        "hook": str(topic_data.get("hook") or ""),
        "source_title": str(topic_data.get("source_title") or ""),
        "source_description": str(topic_data.get("source_description") or ""),
        "source_categories": [str(topic_data.get("category") or "other")],
    }
    ctx = extract_video_context(
        clip_stub,
        transcript_text or str(topic_data.get("one_line_summary") or ""),
        language=str(topic_data.get("language") or "en"),
    )

    web_snippets: List[str] = []
    for item in research_data.get("web", []):
        for res in item.get("results", [])[:2]:
            sn = res.get("snippet", "")
            if sn:
                web_snippets.append(sn[:120])

    prompt = WRITER_PROMPT.format(
        source_title=topic_data.get("source_title") or "(Unknown)",
        category=topic_data.get("category") or ctx.category,
        entities=", ".join(topic_data.get("entities") or ctx.entities) or "(None)",
        one_line_summary=topic_data.get("one_line_summary", ""),
        hook=topic_data.get("hook", ""),
        primary_keyword=primary_kw,
        secondary_keywords=", ".join(keywords_data.get("secondary_keywords", [])),
        longtail=", ".join(keywords_data.get("longtail", [])[:3]),
        transcript_excerpt=(transcript_text or topic_data.get("one_line_summary") or "")[:1500],
        web_snippets="; ".join(web_snippets[:3]) or "None",
        language=topic_data.get("language", "en"),
    )

    if validation_errors:
        err_block = "\n".join(f"- {e}" for e in validation_errors)
        prompt += (
            "\n\nCRITICAL FIX REQUIRED: Previous attempt failed validation with these errors:\n"
            f"{err_block}\n"
            "Fix these exact issues cleanly."
        )

    try:
        data = llm.complete_json(prompt, tier="strong")
        if not isinstance(data, dict):
            raise ValueError("LLM returned non-dict")

        raw_candidates = data.get("title_candidates") or []
        if not isinstance(raw_candidates, list) or len(raw_candidates) < 3:
            raise ValueError("Insufficient title candidates")

        cleaned_cands = [
            _clean_title_candidate(str(c), primary_kw, context=ctx)
            for c in raw_candidates
            if str(c).strip() and not is_generic_slop(str(c))
        ]
        if not cleaned_cands:
            cleaned_cands = [
                _clean_title_candidate(str(c), primary_kw, context=ctx)
                for c in raw_candidates
                if str(c).strip()
            ]

        llm_judged = _llm_judge_titles(
            cleaned_cands,
            primary_kw,
            topic_data.get("one_line_summary", ""),
            llm,
            source_title=str(topic_data.get("source_title") or ""),
        )
        if llm_judged:
            winner, alts = llm_judged
        else:
            winner, alts = _judge_titles(cleaned_cands, primary_kw, context=ctx)

        alts = _pad_title_alternatives(winner, alts, primary_kw, context=ctx)

        desc_body = str(data.get("description_body") or "").strip()
        desc_body = re.sub(r"#\S*", "", desc_body).replace("#", "").strip()
        if not desc_body or is_generic_slop(desc_body):
            desc_body = _heuristic_writer(topic_data, keywords_data, source_url, transcript_text)["description_body"]
        elif source_url and source_url not in desc_body:
            desc_body = f"{desc_body}\n\nFull video: {source_url}"

        ig_body = str(data.get("instagram_caption_body") or desc_body).strip()
        ig_body = re.sub(r"#\S*", "", ig_body).replace("#", "").strip()

        return {
            "title": winner,
            "title_alternatives": alts[:4],
            "description_body": desc_body,
            "instagram_caption_body": ig_body,
        }
    except Exception as exc:
        logger.warning("[s4_writer] LLM writer failed (%s); using deterministic fallback.", exc)
        return _heuristic_writer(topic_data, keywords_data, source_url, transcript_text=transcript_text)
