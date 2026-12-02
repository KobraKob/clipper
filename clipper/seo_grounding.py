"""Shared video-grounding, entity extraction, anti-slop filtering, and deterministic copy builders.

Used by both `clipper.seo` and `seo.*` so titles, title variants, descriptions, and hashtags
stay strictly anchored to the actual clip transcript and source video metadata.
"""
from __future__ import annotations

import pathlib
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

# Generic platform spam tags that must never appear in niche hashtags or tags.
GENERIC_SPAM_TAGS: Set[str] = {
    "viral", "video", "videos", "trending", "trendingnow", "viralvideo", "explore",
    "explorepage", "love", "foryou", "fyp", "foryoupage", "mustwatch", "dailycontent",
    "creatorcommunity", "discover", "watchnow", "videooftheday", "contentcreator",
    "newvideo", "sharethis", "entertainment", "learnsomething", "shortformvideo",
    "youtube", "youtubeshorts", "instagram", "reels", "tiktok", "shorts", "reel",
    "clip", "clips", "amazing", "crazy", "subscribe", "follow", "like", "comment",
    "fypage", "instagood", "instadaily", "reelitfeelit", "trendingreels",
}

# Closed-class function words stripped when evaluating semantic grounding overlap.
FUNCTION_WORDS: Set[str] = set(
    """a an the and or but if so to of in on at for with from by as is are was were be been being
    it its this that these those i you he she we they me him her us them my your his our their
    not no yes do does did done have has had will would can could should may might must shall
    about into than then there here what when where who whom why how all any some more most other
    out up down over under again also too very just even still while since until though although
    such own same both each few every another much many anyone someone everyone nobody nothing
    something anything everything himself herself themselves ourselves yourself myself itself""".split()
)

# Conversational filler, profanity, contractions, and vague verbs that must NOT become
# standalone primary keywords or hashtag phrases.
WEAK_KEYWORD_WORDS: Set[str] = FUNCTION_WORDS | set(
    """yeah okay ok oh uh um hey hi hello well really actually basically honestly literally
    simply truly quietly slowly maybe probably perhaps already almost always never ever
    going gonna wanna gotta kinda sorta stuff thing things way ways part parts time times
    day days week weeks month months year years moment moments instant
    holy crap damn hell shit fuck freaking bloody gosh
    know knew known think thought believe say said says tell tells told ask asked
    make made get got gets give gives gave take takes took come comes came look looks
    feel feels felt seem seems turn turns happen happens start starts stop stops
    put puts aside lived live lives living called call calls keep keeps kept
    want wants need needs try tries tried use used using find found
    right wrong good bad great best better worst big small half whole real true
    didn't don't doesn't can't won't wouldn't shouldn't couldn't isn't aren't wasn't weren't
    i'm you're he's she's it's we're they're i've you've we've they've i'll you'll we'll
    that's there's here's what's who's let's
    january february march april may june july august september october november december
    monday tuesday wednesday thursday friday saturday sunday
    video videos clip clips shorts short reel reels watch follow comment subscribe today now
    reveal revealed explained explain ultimate amazing crazy top""".split()
)

# Sentence-initial words that should NOT be mistaken for named entities just because
# they start with a capital letter.
NON_ENTITY_CAPITALIZED: Set[str] = WEAK_KEYWORD_WORDS | {
    "are", "were", "was", "will", "would", "could", "should", "have", "has", "had",
    "why", "what", "when", "where", "who", "how", "but", "and", "the", "this", "that",
    "these", "those", "every", "never", "always", "stop", "don't", "do", "if", "unless",
    "because", "while", "once", "until", "before", "after", "all", "some", "many", "most",
    "there", "here", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
    "dad", "mom", "boy", "girl", "man", "woman", "people", "someone", "everyone", "nobody",
    "january", "february", "march", "april", "may", "june", "july", "august", "september",
    "october", "november", "december", "monday", "tuesday", "wednesday", "thursday", "friday",
    "saturday", "sunday", "official", "final", "trailer", "teaser", "full", "episode", "part",
}

TRAILING_DANGLING_WORDS: Set[str] = {
    "a", "an", "the", "and", "or", "but", "to", "for", "of", "with", "in", "on", "at",
    "by", "from", "that", "which", "who", "as", "if",
    "into", "onto", "about", "your", "my", "our", "their", "its", "this", "these", "those",
    "above", "below", "under", "over", "between", "through", "during", "before", "after",
    "around", "without", "within", "against", "across", "towards", "toward",
}

# Banned generic template phrases ("why/what/how" clickbait & AI essay filler).
_SLOP_PATTERNS: Tuple[re.Pattern[str], ...] = (
    re.compile(r"\bwhat nobody (?:tells|explains|mentions|knows)\b", re.I),
    re.compile(r"\b(?:the )?secret nobody tells\b", re.I),
    re.compile(r"\bthe hidden mistake\b", re.I),
    re.compile(r"\bimpacts you\b", re.I),
    re.compile(r"\bwhy does .{2,45} matter today\b", re.I),
    re.compile(r"\brules you must know\b", re.I),
    re.compile(r"\bchanges everything we know\b", re.I),
    re.compile(r"\breally works\b", re.I),
    re.compile(r"\bkey breakdown\b", re.I),
    re.compile(r"\bhere is what actually matters\b", re.I),
    re.compile(r"\bpractical takeaways you can apply\b", re.I),
    re.compile(r"\bclear context and practical takeaways\b", re.I),
    re.compile(r"\bsubscribe for (?:more )?(?:high-impact|daily)\b", re.I),
    re.compile(r"\bwhat would you add\?\s*$", re.I),
    re.compile(r"\bsparking a fresh perspective\b", re.I),
    re.compile(r"\bjuxtaposes\b", re.I),
    re.compile(r"\bdives into that paradox\b", re.I),
    re.compile(r"\bprompting viewers to reflect\b", re.I),
    re.compile(r"\bexplore how .{2,45} shape the entire topic\b", re.I),
)

_META_HOOK_RE = re.compile(
    r"^(?:opening|starts|starting|begins|beginning|discussing|explaining|referencing|"
    r"a clip|this clip|the speaker|speaker|narrative)\b",
    re.I,
)

_PROMO_SEGMENT_RE = re.compile(
    r"\b(?:discover it in|watch (?:now )?on|stream(?:ing)? on|only in theaters|"
    r"in dolby|dolby cinema|official (?:music )?video|official audio|lyric video|"
    r"full hd|4k hdr|1080p|720p|4k|h264|x264|subscribe)\b",
    re.I,
)

_DESC_BOILERPLATE_RE = re.compile(
    r"(?:\b(?:subscribe\s+now|follow\s+(?:us\s+)?on|connect\s+with|visit\s+\w+\s+website|"
    r"get\s+tickets\s+now|buy\s+tickets|like\s+\w+\s+on\s+facebook|about\s+[A-Z]\w+\s*:)\b|"
    r"https?://\S+)",
    re.I,
)

_DOMAIN_KEYWORDS: Dict[str, Tuple[str, ...]] = {
    "entertainment": (
        "trailer", "movie", "film", "cinema", "theaters", "theatres", "marvel", "avengers",
        "superhero", "scene", "actor", "actress", "cast", "director", "sequel", "episode",
        "season", "anime", "series", "netflix", "disney", "hbo", "box office", "teaser",
    ),
    "gaming": (
        "game", "gaming", "gameplay", "boss", "elden", "minecraft", "valorant", "fortnite",
        "playstation", "xbox", "nintendo", "steam", "twitch", "esports", "fps", "rpg", "speedrun",
    ),
    "tech": (
        "ai", "software", "code", "coding", "programming", "python", "javascript", "react",
        "api", "llm", "model", "gpu", "cpu", "iphone", "android", "quantum", "cloud", "cybersecurity",
    ),
    "business": (
        "finance", "investing", "investment", "savings", "inflation", "apr", "credit card",
        "debt", "stock", "stocks", "startup", "business", "entrepreneur", "revenue", "profit",
        "marketing", "wealth", "budget", "compound interest", "mortgage", "tax",
    ),
    "education": (
        "learn", "study", "memory", "spaced repetition", "science", "physics", "biology",
        "history", "math", "lesson", "lecture", "explained", "tutorial", "course", "research",
    ),
    "sports": (
        "match", "tournament", "championship", "league", "goal", "cricket", "football",
        "soccer", "nba", "nfl", "ufc", "f1", "athlete", "coach", "score", "playoffs",
    ),
    "music": (
        "song", "album", "track", "lyrics", "singer", "rapper", "concert", "guitar",
        "piano", "beat", "melody", "vocals", "soundtrack", "remix", "official audio",
    ),
    "news": (
        "breaking", "summit", "tariff", "election", "government", "policy", "senate",
        "parliament", "president", "minister", "geopolitics", "report", "headlines",
    ),
    "lifestyle": (
        "routine", "morning routine", "workout", "fitness", "diet", "nutrition", "travel",
        "himalayas", "ladakh", "trekkers", "altitude sickness", "skincare", "recipe", "cooking",
        "wellness", "sleep", "meditation", "productivity", "habit", "habits",
    ),
}

_YOUTUBE_CATEGORY_MAP: Dict[str, str] = {
    "film & animation": "entertainment",
    "entertainment": "entertainment",
    "comedy": "entertainment",
    "gaming": "gaming",
    "science & technology": "tech",
    "education": "education",
    "news & politics": "news",
    "sports": "sports",
    "music": "music",
    "howto & style": "lifestyle",
    "travel & events": "lifestyle",
    "people & blogs": "other",
}


@dataclass(frozen=True)
class VideoContext:
    """Grounded representation of both the clip transcript and its parent video context."""

    clip_title: str
    clip_hook: str
    transcript_text: str
    source_title: str
    clean_source_title: str
    source_channel: str
    source_description: str
    source_categories: Tuple[str, ...]
    source_tags: Tuple[str, ...]
    transcript_context: str
    duration: float
    is_short: bool
    language: str
    category: str
    entities: Tuple[str, ...] = field(default_factory=tuple)
    full_reference: str = ""


def is_generic_slop(text: str) -> bool:
    """Return True if text uses banned generic template / clickbait / essay-slop phrasing."""
    s = " ".join(str(text or "").split())
    if not s:
        return False
    return any(p.search(s) for p in _SLOP_PATTERNS)


def is_meta_commentary(text: str) -> bool:
    """Return True when a clip hook/title is editorial meta-commentary rather than clip content."""
    s = " ".join(str(text or "").split()).strip()
    if not s:
        return False
    return bool(_META_HOOK_RE.match(s))


def is_transcript_fragment_title(title: str, transcript_text: str) -> bool:
    """Return True if title is just a raw first-N-words prefix sliced out of the transcript."""
    t_norm = re.sub(r"[^\w\s']", " ", (title or "").lower()).split()
    tr_norm = re.sub(r"[^\w\s']", " ", (transcript_text or "").lower()).split()
    if not t_norm or not tr_norm:
        return False
    if len(t_norm) <= 7 and tr_norm[: len(t_norm)] == t_norm:
        return True
    # Also catch dangling fragment endings like "I Don'T Know What Half Of"
    if len(t_norm) <= 7 and t_norm[-1] in TRAILING_DANGLING_WORDS:
        return True
    return False


def clean_source_title(raw_title: str) -> str:
    """Extract the clean primary work/video title, stripping upload hashes and promo pipes."""
    raw = " ".join(str(raw_title or "").split()).strip()
    if not raw:
        return ""
    # Clean upload timestamps or raw filenames if a stem was passed
    raw = re.sub(r"^\d{10,}_+", "", raw)
    if "_" in raw and " " not in raw:
        raw = raw.replace("_", " ")
    raw = re.sub(r"\b(?:1080p|720p|2160p|4k|h264|x264|hevc)\b", "", raw, flags=re.I)
    raw = re.sub(r"\s+", " ", raw).strip(" -_|")

    # Split pipe/bullet segments and drop channel promo clutter while keeping title + subtitle
    parts = [p.strip() for p in re.split(r"\s*[|•]\s*", raw) if p.strip()]
    kept: List[str] = []
    for part in parts:
        if kept and _PROMO_SEGMENT_RE.search(part):
            continue
        if len(parts) > 1 and re.fullmatch(r"(?:hd|uhd|4k|trailer|official)", part, re.I):
            continue
        kept.append(part)
    cleaned = " | ".join(kept[:2]) if kept else raw
    return cleaned[:120].strip()


def infer_title_from_filename(source_path: str) -> str:
    """Best-effort clean source title from a local video file path when source_info is absent."""
    if not source_path or re.match(r"^https?://", source_path.strip(), re.I):
        return ""
    stem = pathlib.Path(source_path).stem
    stem = re.sub(r"^\d{10,}_+", "", stem)
    # Remove common downloader prefixes
    stem = re.sub(r"^(?:vidssave\.com_|yt5s\.io_|savefrom_)+", "", stem, flags=re.I)
    if re.fullmatch(r"(?:clip|video|source|input|output|test|sample)[_-]?\d*", stem, re.I):
        return ""
    if re.fullmatch(r"[0-9a-f]{8,}", stem, re.I):
        return ""
    human = re.sub(r"[_]+", " ", stem)
    human = re.sub(r"\s*-\s*", " - ", human)
    human = re.sub(r"\b(?:1080p|720p|2160p|480p|360p|4k|h264|x264|avc1|mp4)\b", "", human, flags=re.I)
    human = re.sub(r"\s+", " ", human).strip(" -_")
    return human[:120] if len(human) >= 4 else ""


def clean_source_description(raw_desc: str, channel: str = "") -> str:
    """Keep only substantive video description sentences, cutting off social/promo boilerplate."""
    text = str(raw_desc or "").strip()
    if not text:
        return ""
    cut_pos = len(text)
    m = _DESC_BOILERPLATE_RE.search(text)
    if m:
        cut_pos = min(cut_pos, m.start())
    if channel:
        about_m = re.search(rf"\bAbout\s+{re.escape(channel)}\b", text, re.I)
        if about_m:
            cut_pos = min(cut_pos, about_m.start())
    head = " ".join(text[:cut_pos].split()).strip(" .,-:|")
    if not head:
        return ""
    return head[:420]


def content_tokens(value: str, *, include_weak: bool = False) -> List[str]:
    """Extract lowercase meaningful tokens (Unicode-aware, camelCase-aware)."""
    text = re.sub(r"([a-z])([A-Z])", r"\1 \2", str(value or ""))
    stop = FUNCTION_WORDS if include_weak else WEAK_KEYWORD_WORDS
    tokens: List[str] = []
    for raw in re.findall(r"[^\W\d_][\w']{1,}", text, flags=re.UNICODE):
        low = raw.lower().strip("'")
        stem = re.sub(r"(?:'s|'re|'ve|'ll|'m|'d|n't)$", "", low)
        if len(low) < 3 and low not in {"ai", "vr", "ar", "uk", "us", "f1", "dc"}:
            continue
        if low in stop or stem in stop:
            continue
        tokens.append(low)
    return tokens


def expanded_tokens(value: str, *, include_weak: bool = True) -> Set[str]:
    """Expand tokens with basic English singular/stem variants for grounding checks."""
    result: Set[str] = set()
    for word in content_tokens(value, include_weak=include_weak):
        result.add(word)
        if len(word) > 4 and word.endswith("ies"):
            result.add(word[:-3] + "y")
        if len(word) > 5 and word.endswith(("ing", "ers")):
            result.add(word[:-3])
        if len(word) > 4 and word.endswith("ed"):
            result.add(word[:-2])
        if len(word) > 4 and word.endswith("s") and not word.endswith("ss"):
            result.add(word[:-1])
    return result


def is_relevant(candidate: str, reference: str) -> bool:
    """Return True if candidate shares meaningful tokens with reference."""
    c_toks = expanded_tokens(candidate, include_weak=True)
    r_toks = expanded_tokens(reference, include_weak=True)
    return bool(c_toks and c_toks.intersection(r_toks))


def is_content_specific(candidate: str, reference: str) -> bool:
    """Validate that candidate text is genuinely grounded in reference (rejects off-topic LLM text)."""
    cand = " ".join(str(candidate or "").split())
    if not cand or is_generic_slop(cand):
        return False
    c_toks = expanded_tokens(cand, include_weak=True)
    r_toks = expanded_tokens(reference, include_weak=True)
    if not c_toks:
        return False
    overlap = c_toks.intersection(r_toks)
    if len(overlap) >= 2:
        return True
    if any(len(tok) >= 5 for tok in overlap):
        return True
    # Also accept short titles that share at least one strong entity/domain token and contain
    # no foreign capitalized topic entity (e.g. rejects "Football Final" for savings clips).
    if len(overlap) == 1:
        foreign_caps = [
            w.lower()
            for w in re.findall(r"\b[A-Z][a-z]{3,}\b", cand)
            if w.lower() not in NON_ENTITY_CAPITALIZED and w.lower() not in r_toks
        ]
        if not foreign_caps and len(c_toks) <= 4:
            return True
    return False


def infer_content_category(
    source_categories: Sequence[str] = (),
    source_title: str = "",
    source_description: str = "",
    transcript_text: str = "",
) -> str:
    """Determine accurate content domain from YouTube categories, parent title, and transcript."""
    for cat in source_categories or ():
        mapped = _YOUTUBE_CATEGORY_MAP.get(str(cat or "").strip().lower())
        if mapped:
            return mapped

    corpus = f"{source_title} {source_description} {transcript_text}".lower()
    scores: Dict[str, int] = {}
    for domain, kws in _DOMAIN_KEYWORDS.items():
        hits = 0
        for kw in kws:
            pattern = rf"\b{re.escape(kw)}\b" if " " not in kw else re.escape(kw)
            if re.search(pattern, corpus):
                # Title hits weigh higher than body hits
                title_hit = bool(re.search(pattern, source_title.lower()))
                hits += 3 if title_hit else 1
        if hits > 0:
            scores[domain] = hits

    if not scores:
        return "other"
    return max(scores.items(), key=lambda item: item[1])[0]


def extract_entities(
    transcript_text: str,
    clean_title: str = "",
    source_description: str = "",
    limit: int = 10,
) -> List[str]:
    """Extract proper nouns and title subjects without capturing sentence-starting filler."""
    entities: List[str] = []
    seen: Set[str] = set()

    def _add(ent: str) -> None:
        clean = " ".join(ent.split()).strip(" .,:;!?\"'()-")
        low = clean.lower()
        words = clean.split()
        if not clean or len(clean) < 3 or low in seen:
            return
        if all(w.lower() in NON_ENTITY_CAPITALIZED for w in words):
            return
        # Drop single-word capitalized sentence starters unless explicitly in source title
        if len(words) == 1 and low in WEAK_KEYWORD_WORDS:
            return
        seen.add(low)
        entities.append(clean)

    # 1. Primary work title (first pipe segment, e.g. "Avengers: Doomsday")
    if clean_title:
        title_head = re.split(r"\s*[|•]\s*", clean_title)[0].strip()
        if ":" in title_head:
            _add(title_head)
        for seg in re.split(r"\s*[:\-–—]\s*", title_head):
            seg_clean = seg.strip()
            if seg_clean and not _PROMO_SEGMENT_RE.search(seg_clean):
                if len(seg_clean.split()) <= 4:
                    _add(seg_clean)

    # 2. Multi-word capitalized entities in transcript and source description (e.g., "Steve Rogers")
    for src in (transcript_text, source_description):
        for m in re.findall(r"\b[A-Z][a-zA-Z']{2,}(?:\s+[A-Z][a-zA-Z']{2,}){1,2}\b", src or ""):
            parts = m.split()
            while len(parts) > 1 and parts[0].lower() in NON_ENTITY_CAPITALIZED:
                parts = parts[1:]
            while len(parts) > 1 and parts[-1].lower() in NON_ENTITY_CAPITALIZED:
                parts.pop()
            if len(parts) >= 2 or (parts and parts[0].lower() not in NON_ENTITY_CAPITALIZED):
                _add(" ".join(parts))

    # 3. Single capitalized entities appearing mid-sentence (preceded by lowercase/comma)
    for src in (transcript_text, source_description):
        for m in re.findall(r"(?<=[a-z,]\s)([A-Z][a-zA-Z']{3,})\b", src or ""):
            if m.lower() not in NON_ENTITY_CAPITALIZED:
                _add(m)

    # 4. Remaining multi-word capitalized phrases in clean_title (e.g. "Final Trailer")
    if clean_title:
        for m in re.findall(r"\b[A-Z][a-zA-Z0-9']+(?:\s+[A-Z][a-zA-Z0-9']+)+\b", clean_title):
            if not _PROMO_SEGMENT_RE.search(m):
                _add(m)

    # 4. All-caps acronyms (2-5 chars) like AI, API, APR, ETF, GDP, UFC, NBA
    for src in (clean_title, transcript_text):
        for m in re.findall(r"\b[A-Z]{2,5}\b", src or ""):
            if m not in {"OK", "THE", "AND", "FOR", "YOU", "ARE", "NOT", "BUT", "ALL", "WHY", "HOW"}:
                _add(m)

    return entities[:limit]


def extract_video_context(
    clip: Optional[Dict[str, Any]],
    transcript_text: str,
    is_short: bool = True,
    language: str = "English",
) -> VideoContext:
    """Build a normalized, clean VideoContext combining clip transcript and parent metadata."""
    clip = clip or {}
    text = " ".join(str(transcript_text or clip.get("text") or "").split())[:6000]

    raw_source_title = str(clip.get("source_title") or clip.get("video_title") or "").strip()
    if not raw_source_title and clip.get("source_video"):
        raw_source_title = infer_title_from_filename(str(clip.get("source_video") or ""))
    clean_st = clean_source_title(raw_source_title)
    source_channel = str(clip.get("source_channel") or clip.get("channel") or "").strip()
    clean_sd = clean_source_description(str(clip.get("source_description") or ""), channel=source_channel)
    raw_cats = tuple(str(c).strip() for c in (clip.get("source_categories") or []) if str(c).strip())
    transcript_ctx = " ".join(str(clip.get("transcript_context") or "").split())[:800]

    raw_clip_title = str(clip.get("title") or "").strip()
    if raw_clip_title and is_transcript_fragment_title(raw_clip_title, text):
        raw_clip_title = ""

    raw_clip_hook = str(clip.get("hook") or "").strip()
    if raw_clip_hook and is_meta_commentary(raw_clip_hook):
        raw_clip_hook = ""

    # Filter parent video tags: keep only tags relevant to clean_source_title, clean_sd, or transcript
    # so channel-wide branding tags (e.g. "dobly", "Dolby Atmos") don't hijack movie dialogue clips.
    tag_ref = f"{clean_st} {clean_sd} {text}"
    filtered_tags: List[str] = []
    for t in clip.get("source_tags") or []:
        t_clean = " ".join(str(t or "").split()).strip()
        if t_clean and len(t_clean) >= 3 and not _is_spam_tag(t_clean):
            if is_relevant(t_clean, tag_ref):
                filtered_tags.append(t_clean)

    category = infer_content_category(
        source_categories=raw_cats,
        source_title=clean_st or raw_source_title,
        source_description=clean_sd,
        transcript_text=text,
    )
    entities = tuple(extract_entities(text, clean_title=clean_st, source_description=clean_sd))

    duration = float(clip.get("duration") or max(0.0, float(clip.get("end", 0)) - float(clip.get("start", 0))))
    if duration <= 0:
        duration = max(15.0, len(text.split()) / 2.5 if text else 30.0)

    ref_parts = [text, clean_st, clean_sd, raw_clip_hook, raw_clip_title, " ".join(filtered_tags), " ".join(raw_cats)]
    full_reference = " ".join(part for part in ref_parts if part).strip()

    return VideoContext(
        clip_title=raw_clip_title,
        clip_hook=raw_clip_hook,
        transcript_text=text,
        source_title=raw_source_title,
        clean_source_title=clean_st,
        source_channel=source_channel,
        source_description=clean_sd,
        source_categories=raw_cats,
        source_tags=tuple(filtered_tags),
        transcript_context=transcript_ctx,
        duration=duration,
        is_short=is_short,
        language=language or "English",
        category=category,
        entities=entities,
        full_reference=full_reference,
    )


def _is_spam_tag(value: str) -> bool:
    key = re.sub(r"[^a-z0-9]", "", str(value or "").lower())
    return not key or key in GENERIC_SPAM_TAGS


def extract_topic_phrases(
    text: str,
    context: Optional[VideoContext] = None,
    n: int = 30,
) -> List[str]:
    """Extract clean, contiguous topic phrases without crossing sentence/capital boundaries."""
    candidates: List[str] = []

    # 1. Anchor with clean source-title subject and detected multi-word entities first
    if context is not None:
        for ent in context.entities:
            ent_low = " ".join(re.findall(r"[^\W\d_][\w']*", ent.lower()))
            if ent_low and not _is_spam_tag(ent_low):
                candidates.append(ent_low)
        if context.clean_source_title:
            head = re.split(r"\s*[|•]\s*", context.clean_source_title)[0]
            for seg in re.split(r"\s*[:\-–—]\s*", head):
                seg_words = [w for w in content_tokens(seg, include_weak=False)]
                if 1 <= len(seg_words) <= 4:
                    candidates.append(" ".join(seg_words))

    # 2. Extract contiguous runs from transcript WITHOUT gluing across Whisper unpunctuated
    # sentence starts (e.g. "...consequences Holy crap..." -> split before capitalized weak/sentence boundary).
    raw_clauses = re.split(r"[.!?,;:\n]+", text or "")
    for clause in raw_clauses:
        raw_words = re.findall(r"[^\W\d_][\w']*", clause)
        run: List[str] = []
        runs: List[List[str]] = []
        for idx, word in enumerate(raw_words):
            low = word.lower()
            # If Whisper omitted a period before a capitalized new sentence ("consequences Holy"),
            # break the run unless both current and previous words are capitalized (proper name).
            prev_word = raw_words[idx - 1] if idx > 0 else ""
            unpunctuated_boundary = (
                idx > 0
                and word[:1].isupper()
                and prev_word[:1].islower()
                and low in NON_ENTITY_CAPITALIZED
            )
            if unpunctuated_boundary or low in WEAK_KEYWORD_WORDS or len(low) < 3:
                if len(run) >= 2:
                    runs.append(run)
                run = []
                if low not in WEAK_KEYWORD_WORDS and len(low) >= 3:
                    run.append(low)
            else:
                run.append(low)
        if len(run) >= 2:
            runs.append(run)

        for chunk in runs:
            for size in (2, 3):
                for start in range(0, max(0, len(chunk) - size + 1)):
                    candidates.append(" ".join(chunk[start : start + size]))

    # 3. Top unigrams from transcript (excluding weak words)
    word_list = content_tokens(text, include_weak=False)
    counts = Counter(word_list)
    first_pos = {w: word_list.index(w) for w in counts}
    top_unigrams = sorted(counts, key=lambda w: (-counts[w], first_pos[w]))[:20]
    candidates.extend(top_unigrams)

    # 4. Also fold in clean source description phrases if available
    if context is not None and context.source_description:
        for w in content_tokens(context.source_description, include_weak=False)[:10]:
            candidates.append(w)

    seen: Set[str] = set()
    unique: List[str] = []
    for phrase in candidates:
        clean = " ".join(phrase.lower().split()).strip()
        key = re.sub(r"[^\w]", "", clean)
        if not key or len(clean) < 3 or _is_spam_tag(clean) or key in seen:
            continue
        seen.add(key)
        unique.append(clean)
        if len(unique) >= n:
            break
    return unique


def extract_clean_sentences(transcript_text: str) -> List[str]:
    """Split transcript into readable, clean sentences/clauses suitable for titles & descriptions."""
    raw = " ".join(str(transcript_text or "").split())
    if not raw:
        return []
    chunks = [c.strip() for c in re.split(r"(?<=[.!?।。])\s+", raw) if c.strip()]
    sentences: List[str] = []
    for chunk in chunks:
        sub_parts = re.split(
            r"(?<=[a-z0-9])\s+(?=(?:Why|What|How|When|Where|Who|But|And|So|Holy|Uh oh|There|All|We|You|They|If|Every|Put|Team|The|This|That|Do you|Does|Are you)\b)",
            chunk,
        )
        for part in sub_parts:
            p = " ".join(part.split()).strip(" ,;:-")
            words = p.split()
            # Trim a dangling trailing preposition when Whisper split mid-phrase
            while len(words) >= 4 and words[-1].lower().strip(".,!?") in TRAILING_DANGLING_WORDS:
                words.pop()
            clean_p = " ".join(words).strip(" ,;:-")
            if len(clean_p.split()) >= 3:
                sentences.append(clean_p)
    return sentences or ([raw] if len(raw.split()) >= 2 else [])


def _trim_dangling(text: str, max_len: int) -> str:
    s = " ".join(str(text or "").split()).strip()
    if len(s) <= max_len:
        return s
    prefix = s[: max(1, max_len - 1)].rsplit(" ", 1)[0].rstrip(",;:-– ")
    words = prefix.split()
    while len(words) > 2 and words[-1].lower().strip(".,!?") in TRAILING_DANGLING_WORDS:
        words.pop()
    result = " ".join(words).rstrip(",;:-– ")
    if not result:
        return s[: max(1, max_len - 1)] + "…"
    return result + ("…" if len(result) < len(s) and not result.endswith(("?", "!", ".")) else "")


def _normalize_title_caps(title: str) -> str:
    words: List[str] = []
    acronyms = {"AI", "API", "SEO", "ROI", "ETF", "GDP", "USD", "EUR", "INR", "CPU", "GPU", "SQL", "USA", "UK", "TV", "CEO", "CTO", "CFO", "VC", "APR", "DIY", "VS", "UFC", "NBA"}
    for w in title.split():
        bare = w.strip(".,!?:;\"'()-")
        if bare.isupper() and len(bare) > 2 and bare not in acronyms:
            chars = list(w.lower())
            for i, ch in enumerate(chars):
                if ch.isalpha():
                    chars[i] = ch.upper()
                    break
            words.append("".join(chars))
        else:
            words.append(w)
    return " ".join(words)


def _format_sentence_title(sentence: str, max_len: int) -> str:
    s = re.sub(r"#\w+", "", str(sentence or "")).strip()
    s = re.sub(r"!{2,}", "", s)
    s = re.sub(r"\?{2,}", "?", s)
    s = " ".join(s.split()).rstrip(".")
    s = _normalize_title_caps(s)
    if s and s[0].islower():
        s = s[0].upper() + s[1:]
    return _trim_dangling(s, max_len)


def _pick_subject_label(context: VideoContext, primary_kw: str) -> str:
    """Choose a human-readable subject name (preferring clean parent title/entity over raw bigram)."""
    if context.clean_source_title:
        head = re.split(r"\s*[|•]\s*", context.clean_source_title)[0].strip()
        if 3 <= len(head) <= 32:
            return head
        # Take first colon part if short (e.g. "Avengers: Doomsday")
        if ":" in head:
            before_after = head.split(":", 1)
            short_work = f"{before_after[0].strip()}: {before_after[1].strip().split()[0]}"
            if len(short_work) <= 30:
                return short_work
    for ent in context.entities:
        if 3 <= len(ent) <= 28:
            return ent
    pk = " ".join(primary_kw.split()[:3]).strip()
    return pk.title() if pk else "Key Moment"


def _score_clause_for_title(clause: str, context: VideoContext, max_len: int = 58) -> float:
    words = clause.split()
    n = len(words)
    score = 0.0
    if 4 <= n <= 11:
        score += 3.0
    elif 3 <= n <= 14:
        score += 1.5
    else:
        score -= 1.0
    if len(clause) <= max_len:
        score += 4.5
    else:
        score -= 7.5
    if "?" in clause:
        score += 2.2
    if re.search(r"\b\d+(?:\.\d+)?%?\b", clause):
        score += 1.5
    # Prefer clauses containing entities or domain words, penalize profanity or pronouns-only starts
    ent_hits = sum(1 for e in context.entities if e.lower() in clause.lower())
    score += ent_hits * 2.5
    toks = content_tokens(clause, include_weak=False)
    score += min(3.0, len(toks) * 0.7)
    if words and words[0].lower() in {"and", "but", "or", "so", "then"}:
        score -= 1.5
    if re.search(r"\b(?:holy crap|crap|shit|fuck|damn)\b", clause, re.I):
        score -= 4.5
    if words and words[-1].lower().strip(".,!?") in TRAILING_DANGLING_WORDS:
        score -= 2.5
    return score


def strip_leading_filler(clause: str) -> str:
    cleaned = re.sub(
        r"^(?:uh+|um+|oh|ah|yeah|okay|ok|well|so|holy crap|crap|uh oh)[,\s]+",
        "",
        clause.strip(),
        flags=re.I,
    ).strip()
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]
    return cleaned or clause


_strip_leading_filler = strip_leading_filler


def build_deterministic_titles(
    context: VideoContext,
    primary_kw: str,
    max_len: int = 58,
) -> List[Dict[str, str]]:
    """Build 3 distinct, natural, video-grounded title variants without generic templates."""
    subject = _pick_subject_label(context, primary_kw)
    sentences = [_strip_leading_filler(s) for s in extract_clean_sentences(context.transcript_text)]
    ranked_clauses = sorted(
        sentences,
        key=lambda c: _score_clause_for_title(c, context, max_len=max_len),
        reverse=True,
    )

    used_keys: Set[str] = set()
    used_clauses: Set[str] = set()

    def _register(cand: str, source_clause: str = "") -> Optional[str]:
        cleaned = _format_sentence_title(cand, max_len)
        key = re.sub(r"[^a-z0-9]+", "", cleaned.lower())
        if not cleaned or len(cleaned) < 8 or key in used_keys or is_generic_slop(cleaned):
            return None
        used_keys.add(key)
        if source_clause:
            used_clauses.add(source_clause.lower())
        return cleaned

    # 1. Direct Impact title: clean subject + key clause or core premise
    direct_title: Optional[str] = None
    best_clause = ranked_clauses[0] if ranked_clauses else ""
    if context.clip_title and not is_generic_slop(context.clip_title):
        cand_ct = context.clip_title
        if subject and subject.lower() not in cand_ct.lower() and len(subject) + len(cand_ct) + 3 <= max_len:
            cand_ct = f"{cand_ct} | {subject}"
        direct_title = _register(cand_ct)

    if not direct_title and best_clause:
        if subject and subject.lower() not in best_clause.lower() and len(subject) <= 26:
            combo = f"{subject} — {best_clause}"
            if len(combo) <= max_len:
                direct_title = _register(combo, best_clause)
            if not direct_title:
                short_clause = _trim_dangling(best_clause.rstrip(".!?"), max(18, max_len - len(subject) - 3))
                direct_title = _register(f"{short_clause} | {subject}", best_clause)
        if not direct_title:
            direct_title = _register(best_clause, best_clause)

    if not direct_title:
        if context.clean_source_title:
            direct_title = _register(context.clean_source_title)
        elif context.clip_hook:
            direct_title = _register(context.clip_hook)
        else:
            direct_title = _register(f"{subject} Highlight") or subject[:max_len]

    # 2. Curiosity / Moment title: distinct second clause, quote, or core takeaway
    curiosity_title: Optional[str] = None
    clause_order = [c for c in ranked_clauses if c.lower() not in used_clauses] + [
        c for c in ranked_clauses if c.lower() in used_clauses
    ]
    for clause in clause_order:
        if (
            subject
            and subject.lower() not in clause.lower()
            and len(clause) + len(subject) + 5 <= max_len
        ):
            cand = f'"{clause.rstrip(".")}" — {subject}'
        elif len(clause) <= max_len:
            cand = clause
        elif subject and subject.lower() not in clause.lower() and len(subject) <= 24:
            short_c = _trim_dangling(clause.rstrip(".!?"), max(16, max_len - len(subject) - 3))
            cand = f"{short_c} — {subject}"
        else:
            cand = clause
        curiosity_title = _register(cand, clause)
        if curiosity_title:
            break
    if not curiosity_title and context.clip_hook and not is_generic_slop(context.clip_hook):
        curiosity_title = _register(context.clip_hook)
    if not curiosity_title and context.source_description:
        first_sd = context.source_description.split(".")[0].strip()
        curiosity_title = _register(first_sd)
    if not curiosity_title:
        kw_phrase = primary_kw.title() if primary_kw else subject
        curiosity_title = _register(f"{kw_phrase} — Full Clip") or f"{subject} Clip"[:max_len]

    # 3. Bold Question / Stakes title: prefer unused spoken question, then unused clause, then grounded question
    question_title: Optional[str] = None
    spoken_questions = [c for c in ranked_clauses if "?" in c and c.lower() not in used_clauses] + [
        c for c in ranked_clauses if "?" in c and c.lower() in used_clauses
    ]
    for q in spoken_questions:
        if subject and subject.lower() not in q.lower() and len(subject) + len(q) + 3 <= max_len:
            cand = f"{q} ({subject})"
        else:
            cand = q
        question_title = _register(cand, q)
        if question_title:
            break

    if not question_title:
        unused_clauses = [c for c in ranked_clauses if c.lower() not in used_clauses]
        for clause in unused_clauses:
            if subject and subject.lower() not in clause.lower() and len(clause) + len(subject) + 3 <= max_len:
                question_title = _register(f"{subject}: {clause}", clause)
            else:
                question_title = _register(clause, clause)
            if question_title:
                break

    if not question_title:
        pk_words = primary_kw.split() if primary_kw else subject.split()
        pk_clean = " ".join(pk_words[:3]).strip()
        if context.category == "entertainment":
            question_title = _register(f"What Happens Next in {subject}?")
        elif pk_clean and pk_clean.lower() != subject.lower():
            question_title = _register(f"Why {pk_clean.title()} Matters in {subject}?")
        else:
            question_title = _register(f"What Happened in {subject}?")
        if not question_title:
            question_title = _format_sentence_title(f"{subject} — Inside the Clip", max_len)

    return [
        {"id": "direct", "title": direct_title, "angle": "Direct Impact"},
        {"id": "curiosity", "title": curiosity_title, "angle": "Curiosity Gap"},
        {"id": "question", "title": question_title, "angle": "Bold Question"},
    ]


def build_deterministic_description(
    context: VideoContext,
    primary_kw: str,
    keywords: Sequence[str],
    chapters: Sequence[Dict[str, str]],
    source_url: Optional[str],
    credit_source: bool,
    bottom_hashtags: Sequence[str],
) -> str:
    """Compose a natural, truthful description directly from parent context & clip transcript."""
    sentences = [_strip_leading_filler(s) for s in extract_clean_sentences(context.transcript_text)]
    ranked_sentences = sorted(
        sentences,
        key=lambda c: _score_clause_for_title(c, context, max_len=110),
        reverse=True,
    )
    subject = _pick_subject_label(context, primary_kw)
    lead_clause = ranked_sentences[0] if ranked_sentences else (sentences[0] if sentences else "")

    # Paragraph 1: Concise above-the-fold grounding line
    if context.clean_source_title and lead_clause:
        lead_punct = lead_clause if lead_clause.endswith((".", "!", "?")) else f"{lead_clause}."
        if context.clean_source_title.lower() in lead_clause.lower():
            above_fold = _trim_dangling(lead_punct, 160)
        else:
            above_fold = _trim_dangling(f'From {context.clean_source_title}: "{lead_punct}"', 165)
    elif context.clip_hook and not is_generic_slop(context.clip_hook):
        hook_clean = context.clip_hook.rstrip(".!?")
        if primary_kw and primary_kw.lower() not in hook_clean.lower():
            above_fold = _trim_dangling(f"{hook_clean} — focused on {primary_kw}.", 160)
        else:
            above_fold = _trim_dangling(f"{hook_clean}.", 160)
    elif lead_clause:
        above_fold = _trim_dangling(lead_clause, 160)
    else:
        above_fold = _trim_dangling(f"Clip featuring {subject}.", 160)

    # Paragraph 2: Concrete summary from remaining transcript sentences + source description
    body_parts: List[str] = []
    if context.source_description:
        sd_first = context.source_description.split(".")[0].strip()
        if sd_first and sd_first.lower() not in above_fold.lower():
            body_parts.append(sd_first.rstrip(".") + ".")
    for sent in sentences:
        if sent.lower().rstrip(".!?") in above_fold.lower():
            continue
        body_parts.append(sent if sent.endswith((".", "!", "?")) else sent + ".")
        if len(body_parts) >= 3:
            break
    if not body_parts and sentences:
        body_parts.append(sentences[0] if sentences[0].endswith((".", "!", "?")) else sentences[0] + ".")
    if not body_parts:
        kw_str = ", ".join(k for k in keywords[:3] if k) or subject
        body_parts.append(f"Highlights from {subject} covering {kw_str}.")

    overview = " ".join(body_parts)[:450].strip()
    chapters_block = "\n".join(f"{c['time']} - {c['label']}" for c in chapters)

    sections = [above_fold, overview]
    if chapters_block:
        sections.append(f"Chapters:\n{chapters_block}")
    if credit_source and source_url and str(source_url).startswith("http"):
        sections.append(f"Links & Resources:\nFull video: {source_url}")
    if bottom_hashtags:
        sections.append(" ".join("#" + str(t).lstrip("#") for t in bottom_hashtags))

    return "\n\n".join(part for part in sections if part.strip())[:5000]


def slug_hashtag(value: str) -> str:
    """Convert phrase into a clean CamelCase hashtag body (preserving Unicode letters & combining marks)."""
    import unicodedata

    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", value or "")
    parts: List[str] = []
    cur: List[str] = []
    for ch in spaced:
        cat = unicodedata.category(ch)
        if cat.startswith(("L", "N", "M")) or ch == "_":
            cur.append(ch)
        else:
            if cur:
                parts.append("".join(cur))
                cur = []
    if cur:
        parts.append("".join(cur))
    return "".join(p[:1].upper() + p[1:] for p in parts if p)


def is_valid_niche_hashtag_phrase(phrase: str) -> bool:
    """Reject hashtags formed solely from conversational filler, profanity, or broken fragments."""
    import unicodedata

    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", phrase or "")
    toks: List[str] = []
    cur: List[str] = []
    for ch in spaced:
        cat = unicodedata.category(ch)
        if cat.startswith(("L", "M")) or ch == "'":
            cur.append(ch.lower())
        else:
            if cur:
                toks.append("".join(cur).strip("'"))
                cur = []
    if cur:
        toks.append("".join(cur).strip("'"))
    toks = [t for t in toks if t]
    if not toks:
        return False
    stems = [re.sub(r"(?:'s|'re|'ve|'ll|'m|'d|n't)$", "", t) for t in toks]
    stems = [s for s in stems if s]
    if not stems:
        return False
    # Every word in the phrase cannot be weak/filler/profanity
    meaningful = [s for s in stems if s not in WEAK_KEYWORD_WORDS and len(s) >= 3]
    if not meaningful:
        return False
    # Reject dangling multi-word phrases ending in a preposition/conjunction/filler
    if len(stems) >= 2 and stems[-1] in TRAILING_DANGLING_WORDS:
        return False
    # Reject phrases containing profanity
    if any(s in {"holy", "crap", "shit", "fuck", "damn", "hell"} for s in stems):
        return False
    return True


def build_clean_hashtags(
    raw_tags: Any,
    context: VideoContext,
    keywords: Sequence[str],
    limit: int = 3,
) -> List[str]:
    """Select clean, specific, video-grounded hashtags with zero spam or filler pollution."""
    candidates: List[str] = []

    # 1. Valid LLM-supplied tags (filtered strictly for relevance & non-slop)
    if isinstance(raw_tags, list):
        for val in raw_tags:
            raw_s = str(val or "").replace("#", "").strip()
            spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", raw_s)
            if raw_s and is_valid_niche_hashtag_phrase(spaced) and is_relevant(spaced, context.full_reference):
                candidates.append(raw_s)

    # 2. Named entities and clean parent video work title (prioritizing full multi-word work/person names)
    if context.clean_source_title:
        head = re.split(r"\s*[|•]\s*", context.clean_source_title)[0].strip()
        if 1 <= len(head.split()) <= 3 and is_valid_niche_hashtag_phrase(head):
            candidates.append(head)

    for ent in context.entities:
        if is_valid_niche_hashtag_phrase(ent):
            # Avoid immediately adding single-word halves of an already-added multi-word work title
            if len(ent.split()) >= 2 or not any(ent.lower() in prev.lower() and prev.lower() != ent.lower() for prev in candidates[:3]):
                candidates.append(ent)

    if context.clean_source_title:
        head = re.split(r"\s*[|•]\s*", context.clean_source_title)[0].strip()
        for seg in re.split(r"\s*[:\-–—]\s*", head):
            if 1 <= len(seg.split()) <= 3 and is_valid_niche_hashtag_phrase(seg):
                candidates.append(seg)

    # 3. Grounded multi-word keywords from the clip
    for kw in keywords:
        kw_s = str(kw or "").strip()
        words = [w for w in kw_s.split() if w.lower() not in WEAK_KEYWORD_WORDS]
        if words and is_valid_niche_hashtag_phrase(" ".join(words[:3])):
            candidates.append(" ".join(words[:3]))

    # 4. Transcript-derived phrases and meaningful unigrams (NO blind "Tips" suffix!)
    for phrase in extract_topic_phrases(context.transcript_text, context=context, n=12):
        if is_valid_niche_hashtag_phrase(phrase):
            candidates.append(phrase)

    # 5. Category tag ONLY as a last-resort contextual anchor if clip has very few entities
    if context.category and context.category != "other":
        cat_map = {
            "entertainment": "Movies" if any(k in context.full_reference.lower() for k in ("trailer", "movie", "film", "theaters")) else "Cinema",
            "tech": "Tech",
            "gaming": "Gaming",
            "business": "Finance",
            "education": "Learning",
            "sports": "Sports",
            "music": "Music",
            "news": "News",
            "lifestyle": "Lifestyle",
        }
        if context.category in cat_map:
            candidates.append(cat_map[context.category])

    result: List[str] = []
    seen: Set[str] = set()
    for val in candidates:
        tag = slug_hashtag(val)
        key = tag.casefold()
        if (
            not tag
            or tag.isdigit()
            or len(tag) < 4
            or len(tag) > 30
            or _is_spam_tag(tag)
            or key in seen
            or not is_valid_niche_hashtag_phrase(val)
            or not (is_relevant(val, context.full_reference) or tag.lower() in {"movies", "cinema", "tech", "gaming", "finance", "learning", "sports", "music", "news", "lifestyle"})
        ):
            continue
        seen.add(key)
        result.append(tag)
        if len(result) >= limit:
            break

    return result
