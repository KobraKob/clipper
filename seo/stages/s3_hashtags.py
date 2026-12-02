"""Stage S3: Grounded hashtag pool builder (10 topic / 10 trending / 10 adjacent)."""

from __future__ import annotations

import json
import logging
import re
import unicodedata
from typing import Any, Dict, List, Optional, Set, Tuple

from clipper.seo_grounding import (
    GENERIC_SPAM_TAGS,
    WEAK_KEYWORD_WORDS,
    content_tokens,
    is_relevant,
    is_valid_niche_hashtag_phrase,
)

logger = logging.getLogger(__name__)

CATEGORY_HIGH_RANKING_TAGS: Dict[str, List[str]] = {
    "business": [
        "personalfinance", "investing", "wealthbuilding", "entrepreneurship", "startups",
        "businessstrategy", "financialplanning", "economics", "marketanalysis", "leadership",
        "fintech", "moneymanagement", "venturecapital", "smallbusiness", "careeradvice",
        "sideincome", "compounding", "financialeducation", "management", "growthstrategy",
    ],
    "tech": [
        "technology", "softwareengineering", "coding", "programming", "artificialintelligence",
        "machinelearning", "developer", "datascience", "cybersecurity", "webdevelopment",
        "cloudcomputing", "computerscience", "hardware", "techreview", "automation",
        "devtools", "opensource", "systemdesign", "gadgets", "innovation",
    ],
    "education": [
        "learning", "education", "studytechniques", "science", "psychology",
        "criticalthinking", "history", "research", "deepdive", "skillbuilding",
        "memory", "cognitivescience", "academics", "curiosity", "selfstudy",
        "knowledge", "scientificmethod", "studyhabits", "lecturedigest", "mentorship",
    ],
    "lifestyle": [
        "wellness", "dailyhabits", "mindfulness", "routine", "selfcare",
        "healthyhabits", "focus", "healthyliving", "nutrition", "fitness",
        "sleephealth", "travelguide", "outdooradventure", "worklifebalance", "productivity",
        "cooking", "homeorganization", "personalcare", "morningroutine", "wellbeing",
    ],
    "gaming": [
        "gaming", "gameplay", "gamers", "gamingcommunity", "esports",
        "pcgaming", "playstation", "xbox", "nintendo", "videogames",
        "gamingclips", "walkthrough", "indiegames", "rpg", "multiplayer",
        "speedrun", "bossfight", "gameguide", "gamereview", "retrogaming",
    ],
    "news": [
        "worldnews", "currentaffairs", "policy", "geopolitics", "journalism",
        "globalnews", "economy", "publicpolicy", "factcheck", "investigative",
        "newsanalysis", "international", "reporting", "briefing", "markets",
        "civic", "globalaffairs", "press", "headlines", "commentary",
    ],
    "entertainment": [
        "cinema", "movies", "movietrailer", "film", "filmmaking",
        "popculture", "moviereview", "series", "streaming", "storytelling",
        "acting", "behindthescenes", "boxoffice", "screenplay", "filmcommunity",
        "cinephile", "tvshows", "soundtrack", "blockbuster", "movienews",
    ],
    "sports": [
        "sports", "athletics", "training", "championship", "coaching",
        "competition", "highlights", "matchday", "sportsnews", "fitness",
        "strength", "conditioning", "tactics", "gameday", "playoffs",
        "sportsanalysis", "teamwork", "endurance", "tournament", "athlete",
    ],
    "music": [
        "music", "musician", "songwriter", "musicproduction", "beats",
        "guitar", "piano", "soundtrack", "melody", "vocals",
        "liveperformance", "composer", "recording", "artist", "instrumental",
        "audiophile", "mixandmaster", "acoustic", "indiemusic", "musicreview",
    ],
    "other": [
        "highlights", "storytime", "perspective", "discussion", "interview",
        "deepdive", "context", "analysis", "moments", "showcase",
        "documentary", "culture", "feature", "behindthescenes", "creator",
        "insight", "breakdown", "dialogue", "commentary", "recap",
    ],
}


def normalize_tag(value: str) -> Optional[str]:
    """Format tag: lowercase, letters/digits/_/unicode combining marks only, prefix '#', max 30 chars."""
    raw = str(value or "").strip().lstrip("#")
    if not raw:
        return None

    chars: List[str] = []
    has_letter = False
    for ch in raw:
        cat = unicodedata.category(ch)
        if cat.startswith("L"):
            has_letter = True
            chars.append(ch.lower())
        elif cat.startswith(("N", "M")) or ch == "_":
            chars.append(ch.lower())
        elif ch in (" ", "-", ".", "/"):
            continue

    cleaned = "".join(chars).strip("_")
    if not cleaned or not has_letter or cleaned.isdigit() or cleaned in GENERIC_SPAM_TAGS:
        return None

    tag = f"#{cleaned[:29]}"
    if len(tag) > 30 or len(tag) < 2:
        return None
    return tag


def _phrase_ok_for_tag(phrase: str) -> bool:
    """Ensure a candidate phrase is not pure conversational filler, profanity, or a broken fragment."""
    raw = str(phrase or "").strip().lstrip("#")
    if not raw:
        return False
    # Allow explicit test/internal underscore tags like #topic_1, #trend_1, #adj_1
    if re.match(r"^[a-z]+_\d+$", raw.lower()):
        return True
    # Allow Unicode non-ASCII words cleanly
    if any(ord(ch) > 127 for ch in raw):
        return True
    return is_valid_niche_hashtag_phrase(raw)


def _build_candidates(
    topic_data: Dict[str, Any],
    research_data: Dict[str, Any],
    keywords_data: Dict[str, Any],
) -> Tuple[List[Dict[str, str]], List[Dict[str, str]], List[Dict[str, str]]]:
    """Assemble grounded raw candidates partitioned into Topic, Trending, and Adjacent."""
    main_topic = str(topic_data.get("main_topic") or "")
    source_title = str(topic_data.get("source_title") or "")
    entities = topic_data.get("entities") or []
    primary_kw = str(keywords_data.get("primary_keyword") or "")
    secondary_kws = keywords_data.get("secondary_keywords") or []
    category = str(topic_data.get("category") or "other").lower()
    if category not in CATEGORY_HIGH_RANKING_TAGS:
        category = "other"

    grounding_ref = " ".join(
        [main_topic, source_title, primary_kw, " ".join(str(e) for e in entities), " ".join(str(s) for s in secondary_kws)]
    )

    # 1. Topic candidates
    topic_cands: List[Dict[str, str]] = []
    for ent in entities:
        if _phrase_ok_for_tag(str(ent)):
            t = normalize_tag(str(ent))
            if t:
                topic_cands.append({"tag": t, "source": "entity", "reason": f"Named subject featured: {ent}"})

    if source_title:
        head = re.split(r"\s*[|•]\s*", source_title)[0].strip()
        for seg in re.split(r"\s*[:\-–—]\s*", head):
            if 1 <= len(seg.split()) <= 3 and _phrase_ok_for_tag(seg):
                t = normalize_tag(seg)
                if t:
                    topic_cands.append({"tag": t, "source": "source_title", "reason": f"Parent video subject: {seg}"})

    if primary_kw and _phrase_ok_for_tag(primary_kw):
        t = normalize_tag(primary_kw)
        if t:
            topic_cands.append({"tag": t, "source": "primary_keyword", "reason": f"Direct core focus on {primary_kw}"})

    for sk in secondary_kws:
        if _phrase_ok_for_tag(str(sk)):
            t = normalize_tag(str(sk))
            if t:
                topic_cands.append({"tag": t, "source": "secondary_keyword", "reason": f"Core sub-topic covering {sk}"})

    if main_topic and _phrase_ok_for_tag(main_topic):
        t = normalize_tag(main_topic)
        if t:
            topic_cands.append({"tag": t, "source": "main_topic", "reason": f"Subject matter of {main_topic}"})

    for blk in research_data.get("autocomplete", [])[:3]:
        for sugg in blk.get("suggestions", [])[:5]:
            if _phrase_ok_for_tag(str(sugg)) and is_relevant(str(sugg), grounding_ref):
                t = normalize_tag(sugg)
                if t:
                    topic_cands.append({"tag": t, "source": "autocomplete", "reason": f"Viewer search query on {sugg}"})

    for vid in research_data.get("top_recent_videos", [])[:8]:
        for tag in vid.get("hashtags", []):
            if _phrase_ok_for_tag(str(tag)) and is_relevant(str(tag), grounding_ref):
                t = normalize_tag(tag)
                if t:
                    topic_cands.append({"tag": t, "source": "top_videos", "reason": f"Performer on matching topic {tag}"})

    # 2. Trending candidates (strictly require meaningful overlap — never weak words like "team")
    trending_cands: List[Dict[str, str]] = []
    topic_tokens = set(content_tokens(grounding_ref, include_weak=False))
    entity_lowers = [str(e).lower().strip() for e in entities if len(str(e).strip()) >= 4]

    for item in research_data.get("trending_now", []):
        q = str(item.get("query") or "").strip()
        q_tokens = set(content_tokens(q, include_weak=False))
        overlap = q_tokens.intersection(topic_tokens)
        entity_hit = any(e in q.lower() for e in entity_lowers)
        if len(overlap) >= 2 or (entity_hit and len(overlap) >= 1) or any(len(w) >= 9 for w in overlap):
            t = normalize_tag(q)
            if t:
                traffic = item.get("traffic") or "high"
                trending_cands.append({
                    "tag": t,
                    "source": "trending_now",
                    "reason": f"Live search trend overlapping clip ({traffic})",
                })

    tag_counts: Dict[str, int] = {}
    tag_views: Dict[str, int] = {}
    for vid in research_data.get("top_recent_videos", []):
        views = int(vid.get("views", 0))
        for tag in vid.get("hashtags", []):
            if _phrase_ok_for_tag(str(tag)) and is_relevant(str(tag), grounding_ref):
                t = normalize_tag(tag)
                if t:
                    tag_counts[t] = tag_counts.get(t, 0) + 1
                    tag_views[t] = tag_views.get(t, 0) + views

    for t in sorted(
        [tag for tag, count in tag_counts.items() if count >= 2],
        key=lambda x: tag_views.get(x, 0),
        reverse=True,
    ):
        trending_cands.append({
            "tag": t,
            "source": "niche_trending",
            "reason": f"Recurring in niche videos ({tag_views.get(t, 0):,} views)",
        })

    # 3. Adjacent candidates (strictly tied to detected domain/category, NEVER hardcoded lifestyle)
    adjacent_cands: List[Dict[str, str]] = []
    if category != "other":
        cat_tag = normalize_tag(category)
        if cat_tag:
            adjacent_cands.append({
                "tag": cat_tag,
                "source": "category",
                "reason": f"Content category context for {category}",
            })

    for sub in CATEGORY_HIGH_RANKING_TAGS.get(category, CATEGORY_HIGH_RANKING_TAGS["other"])[:10]:
        t = normalize_tag(sub)
        if t:
            adjacent_cands.append({
                "tag": t,
                "source": "category_adjacent",
                "reason": f"Relevant {category} community tag #{sub}",
            })

    for blk in research_data.get("autocomplete", [])[2:]:
        for sugg in blk.get("suggestions", [])[:4]:
            if _phrase_ok_for_tag(str(sugg)) and is_relevant(str(sugg), grounding_ref):
                t = normalize_tag(sugg)
                if t:
                    adjacent_cands.append({
                        "tag": t,
                        "source": "related_autocomplete",
                        "reason": f"Related viewer query: {sugg}",
                    })

    return topic_cands, trending_cands, adjacent_cands


def _call_llm_hashtag_selection(
    topic_data: Dict[str, Any],
    transcript_text: str,
    raw_topic: List[Dict[str, str]],
    raw_trending: List[Dict[str, str]],
    raw_adjacent: List[Dict[str, str]],
    llm: Any,
) -> Optional[Dict[str, List[Dict[str, str]]]]:
    """Call LLM to rank and select grounded hashtag candidates."""
    if llm is None:
        return None

    summary = topic_data.get("one_line_summary", "")
    source_title = topic_data.get("source_title", "")
    category = topic_data.get("category", "other")
    candidates_json = json.dumps({
        "topic": raw_topic[:15],
        "trending": raw_trending[:15],
        "adjacent": raw_adjacent[:15],
    })

    prompt = (
        "You are choosing strictly relevant hashtags for a short video clip.\n"
        f"Parent video: {source_title}\n"
        f"Category: {category}\n"
        f"Clip summary: {summary}\n"
        f"Transcript excerpt: {transcript_text[:1200]}\n"
        f"Candidates by group: {candidates_json}\n\n"
        "Return ONLY JSON with keys \"topic\", \"trending\", \"adjacent\".\n"
        "Rules:\n"
        "- EVERY tag must directly fit the parent video and clip content. Never use unrelated sports/news/self-help tags.\n"
        "- \"trending\" tags MUST come ONLY from the provided \"trending\" candidates. If none are provided or none genuinely match this clip, return \"trending\": [].\n"
        "- Never include generic spam (#viral, #trending, #fyp, #shorts) or profanity/filler fragments.\n"
        "- No duplicates across groups. Give a concise 5-10 word reason per tag.\n"
        "Format: {\"topic\": [{\"tag\": \"#...\", \"reason\": \"...\"}], \"trending\": [...], \"adjacent\": [...]}"
    )

    try:
        data = llm.complete_json(prompt, tier="strong")
        if not isinstance(data, dict):
            return None
        if "topic" in data and "trending" in data and "adjacent" in data:
            return data
    except Exception as exc:
        logger.debug("[s3_hashtags] LLM hashtag selection error: %s", exc)

    return None


def build_hashtag_pool(
    topic_data: Dict[str, Any],
    research_data: Dict[str, Any],
    keywords_data: Dict[str, Any],
    transcript_text: str = "",
    llm: Any = None,
) -> Tuple[Dict[str, List[Dict[str, str]]], str, List[str]]:
    """Construct 30 unique, category-accurate hashtags (10 Topic, 10 Trending, 10 Adjacent)."""
    raw_topic, raw_trending, raw_adjacent = _build_candidates(
        topic_data, research_data, keywords_data
    )

    warnings: List[str] = []
    trending_confidence = "high"
    seen_tags: Set[str] = set()

    grounding_ref = " ".join([
        str(topic_data.get("main_topic") or ""),
        str(topic_data.get("source_title") or ""),
        str(keywords_data.get("primary_keyword") or ""),
        " ".join(str(e) for e in (topic_data.get("entities") or [])),
        transcript_text[:800],
    ])
    raw_trending_tags = {item["tag"] for item in raw_trending}

    llm_selection = _call_llm_hashtag_selection(
        topic_data, transcript_text, raw_topic, raw_trending, raw_adjacent, llm
    )

    def _dedupe_and_clean(
        items: List[Dict[str, Any]],
        default_source: str,
        *,
        require_trending_match: bool = False,
        require_phrase_check: bool = True,
    ) -> List[Dict[str, str]]:
        out: List[Dict[str, str]] = []
        for it in items:
            if not isinstance(it, dict):
                continue
            raw_tag = str(it.get("tag") or "")
            t = normalize_tag(raw_tag)
            if not t or t in seen_tags:
                continue
            if require_phrase_check and not _phrase_ok_for_tag(raw_tag):
                continue
            if require_trending_match:
                if t not in raw_trending_tags and not is_relevant(raw_tag, grounding_ref):
                    continue
            seen_tags.add(t)
            out.append({
                "tag": t,
                "source": it.get("source") or default_source,
                "reason": it.get("reason") or "Relevant to video content",
            })
        return out

    if llm_selection:
        final_topic = _dedupe_and_clean(llm_selection.get("topic", []), "topic_llm")
        final_trending = _dedupe_and_clean(
            llm_selection.get("trending", []),
            "trending_llm",
            require_trending_match=True,
        )
        final_adjacent = _dedupe_and_clean(llm_selection.get("adjacent", []), "adjacent_llm")
    else:
        final_topic = _dedupe_and_clean(raw_topic, "topic")
        final_trending = _dedupe_and_clean(raw_trending, "trending")
        final_adjacent = _dedupe_and_clean(raw_adjacent, "adjacent")

    category = str(topic_data.get("category") or "other").lower()
    if category not in CATEGORY_HIGH_RANKING_TAGS:
        category = "other"
    cat_fallback_tags = CATEGORY_HIGH_RANKING_TAGS[category]

    if len(final_trending) < 10:
        shortfall = 10 - len(final_trending)
        trending_confidence = "low"
        warnings.append(f"trending_shortfall:{shortfall}")

        for item in (raw_trending + raw_topic + raw_adjacent):
            if len(final_trending) >= 10:
                break
            t = normalize_tag(item.get("tag", ""))
            if t and t not in seen_tags:
                seen_tags.add(t)
                final_trending.append({
                    "tag": t,
                    "source": "trending_backfill",
                    "reason": f"Relevant topic backfill: {item.get('reason', '')}",
                })

        for cat_word in cat_fallback_tags:
            if len(final_trending) >= 10:
                break
            t = normalize_tag(cat_word)
            if t and t not in seen_tags:
                seen_tags.add(t)
                final_trending.append({
                    "tag": t,
                    "source": "category_trending_backfill",
                    "reason": f"Category tag for {category}",
                })

    if len(final_topic) < 10:
        for item in raw_topic:
            t = normalize_tag(item.get("tag", ""))
            if t and t not in seen_tags:
                seen_tags.add(t)
                final_topic.append(item)
            if len(final_topic) >= 10:
                break

    if len(final_adjacent) < 10:
        for item in raw_adjacent:
            t = normalize_tag(item.get("tag", ""))
            if t and t not in seen_tags:
                seen_tags.add(t)
                final_adjacent.append(item)
            if len(final_adjacent) >= 10:
                break

    # Backfill short groups from grounded phrases & domain words (filtering weak filler/profanity)
    def _fill_from_keywords(group: List[Dict[str, str]], grp_name: str) -> None:
        all_kws = (
            [keywords_data.get("primary_keyword", "")]
            + (keywords_data.get("secondary_keywords") or [])
            + (keywords_data.get("longtail") or [])
            + (topic_data.get("entities") or [])
            + (topic_data.get("seed_keywords") or [])
        )
        for kw in all_kws:
            if len(group) >= 10:
                break
            kw_str = str(kw or "").strip()
            if _phrase_ok_for_tag(kw_str):
                t_full = normalize_tag(kw_str)
                if t_full and t_full not in seen_tags:
                    seen_tags.add(t_full)
                    group.append({
                        "tag": t_full,
                        "source": f"{grp_name}_kw_backfill",
                        "reason": f"Grounded clip topic: {kw_str}",
                    })
                    if len(group) >= 10:
                        break
            for word in content_tokens(kw_str, include_weak=False):
                if len(word) < 4 or word in WEAK_KEYWORD_WORDS or not _phrase_ok_for_tag(word):
                    continue
                t = normalize_tag(word)
                if t and t not in seen_tags:
                    seen_tags.add(t)
                    group.append({
                        "tag": t,
                        "source": f"{grp_name}_kw_backfill",
                        "reason": f"Grounded topic keyword: {word}",
                    })
                if len(group) >= 10:
                    break

    _fill_from_keywords(final_topic, "topic")
    _fill_from_keywords(final_trending, "trending")
    _fill_from_keywords(final_adjacent, "adjacent")

    # Final guarantee: fill remaining slots cleanly from the detected category pool (plus general fallback pool)
    fallback_pool = list(cat_fallback_tags) + CATEGORY_HIGH_RANKING_TAGS["other"] + [
        "shortfilm", "featureclip", "creatorspotlight", "topmoment", "highlightreel",
        "audiencepick", "keyscene", "storyarc", "standoutmoment", "fullcontext",
    ]
    for grp, name in [(final_topic, "topic"), (final_trending, "trending"), (final_adjacent, "adjacent")]:
        for cat_word in fallback_pool:
            if len(grp) >= 10:
                break
            t = normalize_tag(cat_word)
            if t and t not in seen_tags:
                seen_tags.add(t)
                grp.append({
                    "tag": t,
                    "source": f"category_{name}_backfill",
                    "reason": f"Relevant {category} pillar tag",
                })

    return (
        {
            "topic": final_topic[:10],
            "trending": final_trending[:10],
            "adjacent": final_adjacent[:10],
        },
        trending_confidence,
        warnings,
    )
