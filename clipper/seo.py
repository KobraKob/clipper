"""SEO metadata generator for YouTube (Shorts & Long-form) and Instagram Reels.

Generates video-grounded titles, title A/B variants, structured descriptions, chapters,
niche hashtags, hidden search tags, and complementary thumbnail hooks anchored in both
the clip transcript and the parent video context.
"""
from __future__ import annotations

import logging
import os
import re
from collections import Counter
from datetime import datetime, timezone
from difflib import SequenceMatcher
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from .seo_grounding import (
    GENERIC_SPAM_TAGS,
    TRAILING_DANGLING_WORDS,
    WEAK_KEYWORD_WORDS,
    VideoContext,
    build_clean_hashtags,
    build_deterministic_description,
    build_deterministic_titles,
    content_tokens,
    expanded_tokens,
    extract_clean_sentences,
    extract_topic_phrases,
    extract_video_context,
    is_content_specific,
    is_generic_slop,
    is_relevant,
    slug_hashtag,
)

logger = logging.getLogger(__name__)

YT_TITLE_MAX = 100
YT_TITLE_SHORT_OPTIMAL = 55
YT_TITLE_LONG_OPTIMAL = 60
YT_TITLE_MOBILE_THRESHOLD = 48
YT_DESC_MAX = 5000
YT_TAGS_CHARS_MAX = 450
YT_TAGS_TARGET_MAX = 15
YT_NICHE_HASHTAGS_MAX = 3
IG_CAPTION_MAX = 2200
IG_HASHTAGS_MAX = 5

_KEEP_UPPER_ACRONYMS = {
    "AI", "API", "SEO", "ROI", "ETF", "GDP", "USD", "EUR", "INR", "CPU", "GPU",
    "SQL", "USA", "UK", "TV", "CEO", "CTO", "CFO", "VC", "IRS", "DIY", "FAQ", "VS",
    "APR", "UFC", "NBA", "NFL",
}

_COMMON_MISSPELLINGS: Dict[str, List[str]] = {
    "algorithm": ["algoritm", "algorythm"],
    "analytics": ["analitics", "anylitics"],
    "entrepreneur": ["entreprenuer", "enterpreneur"],
    "finance": ["finace", "finnance"],
    "inflation": ["inflaton", "infaltion"],
    "investing": ["investng", "invesitng"],
    "investment": ["investmnt", "invesment"],
    "kubernetes": ["kubernetis", "kubernets"],
    "maintenance": ["maintenence", "maintainance"],
    "nutrition": ["nutriton", "nutrision"],
    "portfolio": ["portfoilo", "porfolio"],
    "productivity": ["productivty", "produtivity"],
    "psychology": ["psycology", "sychology"],
    "recruiting": ["recruting", "recrutment"],
    "strategy": ["stratagy", "stratergy"],
    "strategies": ["stratagies", "stratergies"],
    "business": ["buisness", "busness"],
    "marketing": ["marketng", "markting"],
    "beginner": ["beginer", "begginer"],
    "separate": ["seperate"],
    "definitely": ["definately"],
    "occurrence": ["occurence"],
    "guarantee": ["garantee", "guarentee"],
    "privilege": ["privelege"],
    "recommend": ["recomend", "reccommend"],
    "accommodation": ["accomodation"],
    "receive": ["recieve"],
    "calendar": ["calender"],
    "experience": ["experiance"],
    "technology": ["tecnology", "techonology"],
    "architecture": ["architechture", "archetecture"],
    "himalayas": ["himalaya", "himalyas"],
    "travel": ["travle", "travl"],
    "savings": ["saveings", "saving"],
    "altitude": ["altitud", "alitude"],
    "sickness": ["sikness", "sicknes"],
    "acclimatize": ["acclimate", "aclimatize"],
    "electrolytes": ["electrolites", "electrolite"],
    "muscle": ["musle", "muscel"],
    "exercise": ["excercise", "exersize"],
    "routine": ["routin", "roteen"],
    "compound": ["compund", "compoud"],
    "mortgage": ["morgage", "mortage"],
    "schedule": ["shedule", "scedule"],
    "discipline": ["disipline", "disciplin"],
    "consistent": ["consistant", "consisten"],
    "restaurant": ["resturant", "restaraunt"],
    "ladakh": ["ladak", "ladah"],
}

SEO_PROMPT = """You are a senior YouTube & Instagram Reels editor writing metadata for ONE specific video clip.
Ground EVERYTHING in the parent video context and exact clip transcript below. Never invent facts, people, plots, or claims not supported by the source context or transcript.

Match the actual format and tone of the video (movie/trailer scene, interview, tutorial, news, gaming, finance, comedy, etc.):
- If this is a movie/trailer/story clip, name the movie/show/character/event and describe the actual moment or line. Do NOT write self-help essays or "practical takeaways".
- If this is an educational/finance/tech clip, state the exact mechanism, number, or lesson from the transcript.

STRICTLY FORBIDDEN clichés & slop:
- NEVER write "What Nobody Tells You", "The Hidden Mistake", "How X Impacts You", "Why Does X Matter Today", "X Really Works", "X Changes Everything", "Rules You Must Know", "Key Breakdown", "Here is what actually matters", "practical takeaways you can apply right away", "sparking a fresh perspective", or "Subscribe for daily insights".
- NEVER use generic spam hashtags (#viral, #trending, #fyp, #video, #shorts, #explore, #love) or filler/profanity hashtags (#HolyCrap, #PutAside, #QuestionAbout).

Rules:
1. primary_keyword: 2-4 word search phrase grounded in the video's real subject (movie/show/person/topic).
2. youtube_title: {title_range} chars. Put the core subject/keyword early (first 40-50 chars). Natural, specific, compelling. NO ALL CAPS, NO !!!/???, NO hashtags.
3. title_variants: 3 genuinely distinct, natural titles for this clip (not 3 copies of a why/what/how formula):
   - "direct": clear topic/scene headline
   - "curiosity": standout spoken line, turn, or specific contrast from this clip
   - "question": natural stakes or viewer question actually raised by this clip
4. thumbnail_hooks: 3 short, complementary 2-4 word text overlays (Option A emotion/result, Option B contrast/stakes, Option C mystery/proof) that do NOT duplicate words from youtube_title.
5. above_the_fold: 1-2 natural sentences (~110-160 chars) directly stating what happens or is covered in this clip, naming the real subject.
6. detailed_overview: 2-3 clear, natural sentences summarizing the actual lines, moments, or insights in this clip (no filler, no '#' symbols).
7. chapters: 2-4 concise timestamped chapters starting at "0:00" within {duration:.0f}s (e.g. [{{"time":"0:00","label":"..."}}]).
8. hashtags: 2-3 highly specific niche hashtags naming the real title, person, or topic (e.g. ["AvengersDoomsday","SteveRogers"] or ["CreditCardDebt","CompoundInterest"]).
9. keywords: 6-10 real search phrases combining parent subject + clip topics.
10. alternate_names: 2-4 real alternate phrasings/names for subjects in the clip.
11. misspellings: 2-4 realistic typos/phonetic variants of key names or technical terms.
12. instagram_caption: Concise, engaging 1-2 sentence caption matching the video's tone (no hashtags in body).
- language: {language}

Return ONLY valid JSON:
{{"primary_keyword":"...","youtube_title":"...","title_variants":[{{"id":"direct","title":"...","angle":"Direct Impact"}},{{"id":"curiosity","title":"...","angle":"Curiosity Gap"}},{{"id":"question","title":"...","angle":"Bold Question"}}],"thumbnail_hooks":{{"option_a":"...","option_b":"...","option_c":"..."}},"above_the_fold":"...","detailed_overview":"...","chapters":[{{"time":"0:00","label":"..."}}],"hashtags":["..."],"keywords":["..."],"alternate_names":["..."],"misspellings":["..."],"instagram_caption":"..."}}

Parent video title: {source_title}
Parent channel: {source_channel}
Content category: {category}
Parent description context: {source_description}
Key named entities: {entities}
Clip duration: {duration:.1f}s
Clip transcript:
\"\"\"{text}\"\"\"
"""


def _truncate(value: Any, limit: int) -> str:
    text = " ".join(str(value or "").split())
    if len(text) <= limit:
        return text
    prefix = text[: max(1, limit - 1)].rsplit(" ", 1)[0].rstrip(",;:-– ")
    return (prefix or text[: limit - 1]) + "…"


def _tokens(value: str) -> List[str]:
    return content_tokens(value, include_weak=True)


def _ordered_unique_tokens(value: str) -> List[str]:
    seen: set[str] = set()
    ordered: List[str] = []
    for tok in _tokens(value):
        if tok not in seen:
            seen.add(tok)
            ordered.append(tok)
    return ordered


def _expanded_tokens(value: str) -> set[str]:
    return expanded_tokens(value, include_weak=True)


def _is_relevant(candidate: str, reference: str) -> bool:
    return is_relevant(candidate, reference)


def _is_content_specific(candidate: str, reference: str) -> bool:
    """Validate grounding against reference without rejecting natural phrasing."""
    cand = " ".join(str(candidate or "").split())
    if not cand:
        return False
    c_toks = _expanded_tokens(cand)
    r_toks = _expanded_tokens(reference)
    if not c_toks:
        return False
    overlap = c_toks.intersection(r_toks)
    if len(overlap) >= 2 or any(len(tok) >= 5 for tok in overlap):
        return True
    if len(overlap) == 1:
        foreign_caps = [
            w.lower()
            for w in re.findall(r"\b[A-Z][a-z]{3,}\b", cand)
            if w.lower() not in WEAK_KEYWORD_WORDS and w.lower() not in r_toks
        ]
        if not foreign_caps and len(c_toks) <= 4:
            return True
    return False


def _is_spam_tag(value: str) -> bool:
    key = re.sub(r"[^a-z0-9]", "", str(value or "").lower())
    return not key or key in GENERIC_SPAM_TAGS


def _slug_tag(value: str) -> str:
    return slug_hashtag(value)


def _capitalize_word_preserving_punct(word: str) -> str:
    chars = list(word.lower())
    for idx, ch in enumerate(chars):
        if ch.isalpha():
            chars[idx] = ch.upper()
            break
    return "".join(chars)


def _clean_title(value: Any, limit: int) -> str:
    """Normalize title: strip hashtags, repeated punctuation, and shouting ALL CAPS."""
    cleaned = re.sub(r"#\w+", "", str(value or ""))
    cleaned = " ".join(cleaned.split())
    if not cleaned:
        return ""
    cleaned = re.sub(r"!{2,}", "", cleaned)
    cleaned = re.sub(r"\?{2,}", "?", cleaned)
    words: List[str] = []
    for word in cleaned.split():
        bare = word.strip(".,!?:;\"'()-")
        if bare.isupper() and len(bare) > 2 and bare not in _KEEP_UPPER_ACRONYMS:
            words.append(_capitalize_word_preserving_punct(word))
        else:
            words.append(word)
    cleaned = " ".join(words).rstrip("!").strip()
    return _truncate(cleaned, limit)


def _top_keywords(text: str, n: int = 20) -> List[str]:
    words = content_tokens(text, include_weak=False)
    counts = Counter(words)
    first = {word: words.index(word) for word in counts}
    return sorted(counts, key=lambda word: (-counts[word], first[word]))[:n]


def _topic_phrases(text: str, n: int = 40, context: Optional[VideoContext] = None) -> List[str]:
    return extract_topic_phrases(text, context=context, n=n)


def _choose_primary_keyword(
    llm_primary: str,
    keywords: Sequence[str],
    clip: Dict[str, Any],
    text: str,
    context: Optional[VideoContext] = None,
) -> str:
    reference = context.full_reference if context else f"{clip.get('title', '')} {clip.get('hook', '')} {text}"
    cleaned_llm = " ".join(str(llm_primary or "").replace("#", "").split()).lower().strip()
    if (
        cleaned_llm
        and not _is_spam_tag(cleaned_llm)
        and _is_relevant(cleaned_llm, reference)
        and any(tok not in WEAK_KEYWORD_WORDS for tok in content_tokens(cleaned_llm, include_weak=True))
    ):
        return cleaned_llm

    # Prefer clean parent work entity or multi-word named entities present in context
    if context is not None:
        for ent in context.entities:
            ent_low = " ".join(re.findall(r"[^\W\d_][\w']*", ent.lower()))
            if ent_low and len(ent_low.split()) >= 2 and not _is_spam_tag(ent_low):
                return ent_low

    seed = f"{text} {context.clean_source_title if context else ''} {clip.get('hook', '')}".strip() or str(clip.get("title", ""))
    phrases = _topic_phrases(seed, n=12, context=context)
    for phrase in phrases:
        if len(phrase.split()) == 2 and not _is_spam_tag(phrase):
            return phrase
    for phrase in phrases:
        if len(phrase.split()) >= 2 and not _is_spam_tag(phrase):
            return phrase
    for kw in keywords:
        if not _is_spam_tag(kw) and content_tokens(kw, include_weak=False):
            return kw
    top = _top_keywords(seed, 3)
    return " ".join(top[:2]) if top else "video clip"


def _is_front_loaded(title: str, primary_keyword: str) -> bool:
    pk_tokens = content_tokens(primary_keyword, include_weak=False) or _tokens(primary_keyword)
    if not pk_tokens:
        return True
    head = (title or "")[:YT_TITLE_MOBILE_THRESHOLD].lower()
    return any(re.search(rf"\b{re.escape(tok)}\b", head) for tok in pk_tokens)


def _front_load_title(
    title: str,
    primary_keyword: str,
    max_len: int,
    context: Optional[VideoContext] = None,
) -> str:
    """Preserve natural titles that already feature the subject/keyword early; prepend only if buried."""
    cleaned = _clean_title(title, max_len)
    if not cleaned:
        return ""
    if _is_front_loaded(cleaned, primary_keyword):
        return cleaned
    if context is not None:
        head = cleaned[:YT_TITLE_MOBILE_THRESHOLD].lower()
        if any(ent.lower() in head for ent in context.entities if len(ent) >= 3):
            return cleaned
        if context.clean_source_title:
            work_head = re.split(r"\s*[|•:]\s*", context.clean_source_title)[0].strip().lower()
            if len(work_head) >= 4 and work_head in head:
                return cleaned
    pk_tokens = content_tokens(primary_keyword, include_weak=False) or _tokens(primary_keyword)
    if not pk_tokens:
        return cleaned
    prefix = " ".join(w.title() for w in pk_tokens[:2])
    if len(prefix) + 2 + 16 <= max_len:
        return _truncate(f"{prefix}: {cleaned}", max_len)
    return cleaned


def _format_timestamp(seconds: float) -> str:
    secs = max(0, int(round(seconds)))
    mins, rem = divmod(secs, 60)
    hours, mins = divmod(mins, 60)
    if hours > 0:
        return f"{hours}:{mins:02d}:{rem:02d}"
    return f"{mins}:{rem:02d}"


def _parse_timestamp(ts: str) -> Optional[float]:
    parts = str(ts or "").strip().split(":")
    if not (2 <= len(parts) <= 3):
        return None
    try:
        nums = [int(p) for p in parts]
    except ValueError:
        return None
    if any(n < 0 for n in nums):
        return None
    if len(nums) == 2:
        return float(nums[0] * 60 + nums[1])
    return float(nums[0] * 3600 + nums[1] * 60 + nums[2])


def _clean_chapter_label(raw_label: str, fallback: str) -> str:
    raw = re.sub(r"\s+", " ", str(raw_label or "")).strip(" -:.")
    raw = re.sub(
        r"^(?:uh+|um+|oh|ah|yeah|okay|ok|well|so|holy crap|crap|uh oh)[,\s]+",
        "",
        raw,
        flags=re.I,
    ).strip(" -:.")
    if not raw:
        return fallback
    words = raw.split()
    trimmed_words: List[str] = []
    for idx, w in enumerate(words[:6]):
        if idx >= 2 and w.endswith((",", ";", ":")):
            trimmed_words.append(w.rstrip(",;:"))
            break
        trimmed_words.append(w.rstrip(",;:"))
    while len(trimmed_words) > 2 and trimmed_words[-1].lower() in TRAILING_DANGLING_WORDS:
        trimmed_words.pop()
    label = " ".join(trimmed_words).strip(" -:.,;")
    if not label:
        return fallback
    return label[:1].upper() + label[1:]


def generate_chapters(
    clip: Dict[str, Any],
    transcript_text: str,
    segments: Optional[Sequence[Dict[str, Any]]] = None,
    llm_chapters: Any = None,
) -> List[Dict[str, str]]:
    """Build 0:00-anchored timestamp chapters aligned with clip duration and transcript segments."""
    duration = float(clip.get("duration") or max(0.0, float(clip.get("end", 0)) - float(clip.get("start", 0))))
    if duration <= 0:
        word_count = len((transcript_text or "").split())
        duration = max(15.0, min(60.0, word_count / 2.5 if word_count else 30.0))

    if isinstance(llm_chapters, list) and len(llm_chapters) >= 2:
        parsed: List[Tuple[float, str]] = []
        for item in llm_chapters:
            if not isinstance(item, dict):
                continue
            t_sec = _parse_timestamp(str(item.get("time") or ""))
            label = _clean_chapter_label(str(item.get("label") or ""), "")
            if t_sec is None or not label:
                continue
            if not parsed:
                t_sec = 0.0
            if t_sec >= max(3.0, duration - 1.5):
                continue
            if parsed and t_sec <= parsed[-1][0] + 3.0:
                continue
            parsed.append((t_sec, label))
        if len(parsed) >= 2 and parsed[0][0] == 0.0:
            return [{"time": _format_timestamp(t), "label": lbl} for t, lbl in parsed[:5]]

    clip_start = float(clip.get("start", 0.0))
    if segments:
        rel_segments: List[Tuple[float, str]] = []
        for seg in segments:
            s_start = float(seg.get("start", 0.0)) - clip_start
            s_text = str(seg.get("text") or "").strip()
            if -0.5 <= s_start < duration - 2.0 and s_text:
                rel_segments.append((max(0.0, s_start), s_text))
        if len(rel_segments) >= 2:
            chosen: List[Tuple[float, str]] = [(0.0, _clean_chapter_label(rel_segments[0][1], "Opening Moment"))]
            min_gap = max(10.0, duration / 4.0) if duration >= 30.0 else max(5.0, duration / 4.0)
            for s_t, s_txt in rel_segments[1:]:
                if s_t - chosen[-1][0] >= min_gap and s_t < duration - 2.5:
                    chosen.append((s_t, _clean_chapter_label(s_txt, "Key Moment")))
                if len(chosen) >= 4:
                    break
            if len(chosen) >= 2:
                return [{"time": _format_timestamp(t), "label": lbl} for t, lbl in chosen]

    sentences = extract_clean_sentences(transcript_text)
    top_kws = _top_keywords(transcript_text, 4)
    kw_label = top_kws[0].title() if top_kws else str(clip.get("title") or "Opening")[:24]
    first_label = _clean_chapter_label(sentences[0], kw_label) if sentences else kw_label
    if duration < 18.0:
        second_label = _clean_chapter_label(sentences[-1], "Closing Moment") if len(sentences) > 1 else "Closing Moment"
        return [
            {"time": "0:00", "label": first_label},
            {"time": _format_timestamp(max(4.0, duration * 0.48)), "label": second_label},
        ]

    mid_t = round(duration * 0.35)
    end_t = round(duration * 0.72)
    mid_label = _clean_chapter_label(sentences[1], "Main Turning Point") if len(sentences) > 1 else "Main Turning Point"
    end_label = _clean_chapter_label(sentences[-1], "Closing Moment") if len(sentences) > 2 else "Closing Moment"
    return [
        {"time": "0:00", "label": first_label},
        {"time": _format_timestamp(mid_t), "label": mid_label},
        {"time": _format_timestamp(end_t), "label": end_label},
    ]


def _generate_misspellings(terms: Sequence[str]) -> List[str]:
    """Generate realistic misspellings and phonetic variants for search tags."""
    variants: List[str] = []
    seen: set[str] = set()

    def _add(val: str) -> None:
        clean = " ".join(val.lower().split()).strip()
        if clean and len(clean) >= 4 and clean not in seen and not _is_spam_tag(clean):
            seen.add(clean)
            variants.append(clean)

    for term in terms:
        words = re.findall(r"[a-zA-Z]+", str(term).lower())
        if not words:
            continue
        for idx, word in enumerate(words):
            if word in _COMMON_MISSPELLINGS:
                for typo in _COMMON_MISSPELLINGS[word]:
                    _add(" ".join(words[:idx] + [typo] + words[idx + 1 :]))
            if len(word) >= 5:
                collapsed = re.sub(r"([a-z])\1", r"\1", word, count=1)
                if collapsed != word:
                    _add(" ".join(words[:idx] + [collapsed] + words[idx + 1 :]))
                if "ph" in word:
                    _add(" ".join(words[:idx] + [word.replace("ph", "f", 1)] + words[idx + 1 :]))
                if "tion" in word:
                    _add(" ".join(words[:idx] + [word.replace("tion", "shun", 1)] + words[idx + 1 :]))
                    _add(" ".join(words[:idx] + [word.replace("tion", "sion", 1)] + words[idx + 1 :]))
                if "sc" in word:
                    _add(" ".join(words[:idx] + [word.replace("sc", "s", 1)] + words[idx + 1 :]))
                if "ck" in word:
                    _add(" ".join(words[:idx] + [word.replace("ck", "k", 1)] + words[idx + 1 :]))
                if "ie" in word:
                    _add(" ".join(words[:idx] + [word.replace("ie", "ei", 1)] + words[idx + 1 :]))
                elif "ei" in word:
                    _add(" ".join(words[:idx] + [word.replace("ei", "ie", 1)] + words[idx + 1 :]))
    return variants


def _generate_alternate_names(primary_kw: str, keywords: Sequence[str]) -> List[str]:
    """Generate grounded alternate phrasing / word-order variants when LLM alternates are absent."""
    alternates: List[str] = []
    seen: set[str] = set()

    def _add(val: str) -> None:
        clean = " ".join(val.lower().split()).strip()
        if clean and len(clean) >= 4 and clean not in seen and not _is_spam_tag(clean):
            seen.add(clean)
            alternates.append(clean)

    for phrase in [primary_kw, *keywords[:5]]:
        parts = content_tokens(phrase, include_weak=False)
        if len(parts) == 2:
            _add(f"{parts[1]} {parts[0]}")
            _add(f"{parts[0]} {parts[1]} clip")
        elif len(parts) == 1 and len(parts[0]) >= 4:
            tok = parts[0]
            _add(f"{tok} explained")
            _add(f"{tok} moment")
    return alternates


def _is_plausible_variant(candidate: str, reference_tokens: Sequence[str]) -> bool:
    """Validate an LLM-suggested misspelling or alternate name against grounded words."""
    cand_words = re.findall(r"[a-z]{3,}", candidate.lower())
    if not cand_words or _is_spam_tag(candidate):
        return False
    for cw in cand_words:
        if cw in reference_tokens:
            return True
        if any(SequenceMatcher(None, cw, rt).ratio() >= 0.72 for rt in reference_tokens):
            return True
    return False


def _does_not_duplicate_title(thumb_hook: str, title: str) -> bool:
    """Ensure thumbnail text complements the title rather than repeating exact words/phrases."""
    t_clean = re.sub(r"[^a-z0-9\s]", "", thumb_hook.lower()).strip()
    title_clean = re.sub(r"[^a-z0-9\s]", "", title.lower()).strip()
    if not t_clean:
        return False
    if len(t_clean) >= 5 and t_clean in title_clean:
        return False
    thumb_words = set(_tokens(thumb_hook))
    title_words = set(_tokens(title))
    if not thumb_words:
        return True
    overlap_ratio = len(thumb_words & title_words) / float(len(thumb_words))
    return overlap_ratio < 0.7


def generate_thumbnail_hooks(
    title: str,
    hook: str,
    text: str,
    keywords: Sequence[str],
    llm_hooks: Optional[Dict[str, Any]] = None,
    avoid_titles: Sequence[str] = (),
) -> Dict[str, str]:
    """Generate 3 complementary 2-4 word thumbnail text hooks (never duplicating title)."""
    numbers = re.findall(r"\b\d+(?:\.\d+)?%?\b", f"{hook} {text}")
    lower = f"{hook} {text}".lower()
    all_titles = [title, *avoid_titles]

    def _is_distinct(cand: str) -> bool:
        return all(_does_not_duplicate_title(cand, t) for t in all_titles if t)

    kw_pool = [
        w.upper()
        for w in _ordered_unique_tokens(" ".join(keywords) + " " + text)
        if len(w) >= 4 and w.lower() not in WEAK_KEYWORD_WORDS
    ]
    title_toks = {w.upper() for t in all_titles for w in _tokens(t)}
    non_title_kws = [w for w in kw_pool if w not in title_toks]
    focus = non_title_kws[0] if non_title_kws else (kw_pool[0] if kw_pool else "MOMENT")

    if numbers:
        fb_a = f"{numbers[0]} REALITY"
    elif re.search(r"\b(?:lose|loses|eats|drain|drains|cost|costs|mistake|trap|risk)\b", lower):
        fb_a = "SILENT LOSS"
    elif re.search(r"\b(?:double|grow|win|boost|save|protect)\b", lower):
        fb_a = "FAST RESULT"
    else:
        fb_a = f"REAL {focus}"[:18]

    if re.search(r"\b(?:never|stop|avoid|mistake|don't|do not)\b", lower):
        fb_b = "STOP THIS"
    elif re.search(r"\b(?:vs|versus|instead of|compare)\b", lower):
        fb_b = "SIDE BY SIDE"
    else:
        fb_b = "HIGH STAKES"

    fb_c = f"INSIDE {focus}"[:18] if focus != "MOMENT" else "THE TURNING POINT"

    fallbacks = {
        "option_a": " ".join(fb_a.split()[:3]).upper(),
        "option_b": " ".join(fb_b.split()[:4]).upper(),
        "option_c": " ".join(fb_c.split()[:3]).upper(),
    }
    safe_alts = {
        "option_a": ["BIG SHIFT", "REAL IMPACT", "KEY MOMENT"],
        "option_b": ["WRONG MOVE", "HIGH STAKES", "THE CATCH"],
        "option_c": ["LOOK CLOSER", "TRUE COST", "WHAT CHANGED"],
    }

    result: Dict[str, str] = {}
    used_hooks: set[str] = set()
    raw_dict = llm_hooks if isinstance(llm_hooks, dict) else {}
    for key, fb in fallbacks.items():
        candidate = " ".join(str(raw_dict.get(key) or "").replace("#", "").split()[:4]).upper()
        word_count = len(candidate.split())
        if candidate and 1 <= word_count <= 4 and _is_distinct(candidate) and candidate not in used_hooks:
            result[key] = candidate
        elif _is_distinct(fb) and fb not in used_hooks:
            result[key] = fb
        else:
            chosen = next((a for a in safe_alts[key] if _is_distinct(a) and a not in used_hooks), safe_alts[key][0])
            result[key] = chosen
        used_hooks.add(result[key])
    return result


def _niche_hashtags(
    raw_tags: Any,
    keywords: Sequence[str],
    clip: Dict[str, Any],
    text: str,
    limit: int = YT_NICHE_HASHTAGS_MAX,
    context: Optional[VideoContext] = None,
) -> List[str]:
    ctx = context or extract_video_context(clip, text)
    return build_clean_hashtags(raw_tags, ctx, keywords, limit=limit)


def _trending_hashtags(
    trending_topics: Optional[Sequence[Any]],
    reference: str,
    excluded: Iterable[str],
    limit: int = 3,
) -> List[str]:
    """Return only current feed terms that strongly overlap the clip; never pad with unrelated trends."""
    excluded_keys = {item.casefold() for item in excluded}
    candidates: List[str] = []
    reference_tokens = set(content_tokens(reference, include_weak=False))
    for item in trending_topics or []:
        title = str(item.get("title", "")) if isinstance(item, dict) else str(item)
        tag = _slug_tag(title)
        overlap = set(content_tokens(title, include_weak=False)).intersection(reference_tokens)
        strong_overlap = len(overlap) >= 2 or any(len(word) >= 9 for word in overlap)
        if tag and not _is_spam_tag(tag) and strong_overlap and tag.casefold() not in excluded_keys:
            candidates.append(tag)

    result: List[str] = []
    seen: set[str] = set()
    for tag in candidates:
        key = tag.casefold()
        if key not in seen:
            seen.add(key)
            result.append(tag)
        if len(result) >= limit:
            break
    return result


def _ensure_unique_variant_ids(variants: Sequence[Dict[str, str]]) -> List[Dict[str, str]]:
    """Ensure every generated title variant has a stable, unique selection ID."""
    used: set[str] = set()
    result: List[Dict[str, str]] = []
    for index, variant in enumerate(variants, start=1):
        candidate = str(variant.get("id") or "").strip() or f"variant_{index}"
        if candidate in used:
            candidate = f"variant_{index}"
            suffix = 2
            while candidate in used:
                candidate = f"variant_{index}_{suffix}"
                suffix += 1
        used.add(candidate)
        result.append({**variant, "id": candidate})
    return result


def fallback_metadata(
    clip: Dict[str, Any],
    text: str,
    is_short: bool = True,
    segments: Optional[Sequence[Dict[str, Any]]] = None,
    source_url: Optional[str] = None,
    credit_source: bool = True,
    context: Optional[VideoContext] = None,
) -> Dict[str, Any]:
    """Deterministic, video-grounded clip metadata used when the LLM is unavailable."""
    max_title = YT_TITLE_SHORT_OPTIMAL if is_short else YT_TITLE_LONG_OPTIMAL
    ctx = context or extract_video_context(clip, text, is_short=is_short)

    phrases = _topic_phrases(ctx.transcript_text, n=12, context=ctx)
    top_words = _top_keywords(f"{ctx.transcript_text} {ctx.clean_source_title}", 12)
    keywords = list(dict.fromkeys(phrases + top_words))[:15]
    primary_kw = _choose_primary_keyword("", keywords, clip, ctx.transcript_text, context=ctx)

    variants = build_deterministic_titles(ctx, primary_kw, max_len=max_title)
    variants = [
        {**v, "title": _clean_title(v["title"], max_title)[:YT_TITLE_MAX]}
        for v in variants
    ]
    variants = _ensure_unique_variant_ids(variants)
    main_title = variants[0]["title"]

    niche_tags = _niche_hashtags([], keywords, clip, ctx.transcript_text, limit=YT_NICHE_HASHTAGS_MAX, context=ctx)
    chapters = generate_chapters(clip, ctx.transcript_text, segments=segments)
    bottom_tags = list(niche_tags)
    if is_short and "shorts" not in {t.casefold() for t in bottom_tags}:
        bottom_tags.append("Shorts")

    description = build_deterministic_description(
        context=ctx,
        primary_kw=primary_kw,
        keywords=keywords,
        chapters=chapters,
        source_url=source_url,
        credit_source=credit_source,
        bottom_hashtags=bottom_tags,
    )
    above_fold = description.split("\n\n")[0]

    thumbnail_hooks = generate_thumbnail_hooks(
        main_title,
        ctx.clip_hook or main_title,
        ctx.transcript_text,
        keywords,
        avoid_titles=[v["title"] for v in variants],
    )

    ig_caption = above_fold
    if ctx.clean_source_title and ctx.clean_source_title.lower() not in ig_caption.lower():
        ig_caption = _truncate(f"{above_fold} ({ctx.clean_source_title})", IG_CAPTION_MAX - 120)

    return {
        "primary_keyword": primary_kw,
        "youtube_title": main_title,
        "title_variants": variants,
        "selected_title_variant": "direct",
        "thumbnail_hooks": thumbnail_hooks,
        "youtube_description": description,
        "chapters": chapters,
        "keywords": keywords,
        "hashtags": niche_tags,
        "instagram_caption": ig_caption,
    }


def generate_metadata(
    clip: Dict[str, Any],
    transcript_text: str,
    llm: Any = None,
    language: str = "English",
    source_url: Optional[str] = None,
    credit_source: bool = True,
    trending_topics: Optional[Sequence[Any]] = None,
    trend_region: str = "IN",
    is_short: bool = True,
    segments: Optional[Sequence[Dict[str, Any]]] = None,
    use_engine: Optional[bool] = None,
) -> Dict[str, Any]:
    """Create viewer-aligned & search-aligned SEO metadata grounded in video context + transcript."""
    should_use_engine = (
        use_engine is True
        or (use_engine is None and os.getenv("SEO_ENGINE", "").lower() in ("pipeline", "engine", "true"))
    )
    if should_use_engine:
        try:
            from seo.config import SEOConfig
            from seo.pipeline import SEOPipeline

            config = SEOConfig(geo=trend_region, language=language)
            pipeline = SEOPipeline(config=config, llm=llm)
            return pipeline.run(
                clip=clip,
                transcript_text=transcript_text,
                segments=segments,
                source_url=source_url,
                is_short=is_short,
                trending_topics=trending_topics,
            )
        except Exception as exc:
            logger.warning("[seo] SEOPipeline execution failed (%s); falling back to direct generator.", exc)

    ctx = extract_video_context(clip, transcript_text, is_short=is_short, language=language)
    text = ctx.transcript_text
    reference = ctx.full_reference
    max_title = YT_TITLE_SHORT_OPTIMAL if is_short else YT_TITLE_LONG_OPTIMAL
    title_range = "35-55" if is_short else "50-65"

    raw: Dict[str, Any] = {}
    if llm is not None and (text or ctx.clean_source_title):
        prompt = SEO_PROMPT.format(
            language=language,
            source_title=ctx.clean_source_title or ctx.source_title or "(Unknown)",
            source_channel=ctx.source_channel or "(Unknown)",
            category=ctx.category,
            source_description=ctx.source_description or "(None provided)",
            entities=", ".join(ctx.entities) or "(None)",
            duration=ctx.duration,
            title_range=title_range,
            text=text or ctx.clean_source_title,
        )
        try:
            raw = llm.complete_json(prompt, tier="strong") or {}
            if not isinstance(raw, dict):
                raw = {}
        except Exception as exc:
            logger.warning("[seo] LLM metadata failed (%s); using deterministic fallback.", exc)
            raw = {}

    fallback = fallback_metadata(
        clip,
        text,
        is_short=is_short,
        segments=segments,
        source_url=source_url,
        credit_source=credit_source,
        context=ctx,
    )

    def candidate_list(key: str) -> List[str]:
        value = raw.get(key)
        if not isinstance(value, list):
            return []
        return [str(item).strip() for item in value if str(item).strip()]

    # 1. Keywords & Primary Keyword
    keywords: List[str] = []
    seen_keywords: set[str] = set()
    raw_kw_pool = candidate_list("keywords") + [str(item) for item in fallback["keywords"]] + _top_keywords(text, 20)
    for value in raw_kw_pool:
        keyword = " ".join(str(value).replace("#", "").split()).lower().strip()
        key = keyword.casefold()
        if (
            not keyword
            or _is_spam_tag(keyword)
            or key in seen_keywords
            or not _is_relevant(keyword, reference)
            or not content_tokens(keyword, include_weak=False)
        ):
            continue
        seen_keywords.add(key)
        keywords.append(keyword)
        if len(keywords) >= 15:
            break

    primary_kw = _choose_primary_keyword(
        str(raw.get("primary_keyword") or ""),
        keywords,
        clip,
        text,
        context=ctx,
    )
    if primary_kw not in keywords:
        keywords.insert(0, primary_kw)
        keywords = keywords[:15]

    # 2. Front-loaded Title & 3 Distinct Variants (grounded in VideoContext, anti-slop)
    candidate_title = _clean_title(raw.get("youtube_title") or "", max_title)
    if candidate_title and _is_content_specific(candidate_title, reference):
        title = _front_load_title(candidate_title, primary_kw, max_title, context=ctx)
    else:
        title = _clean_title(fallback["youtube_title"], max_title)
    title = title[:YT_TITLE_MAX]

    raw_variants = raw.get("title_variants")
    variants: List[Dict[str, str]] = []
    seen_variant_titles: set[str] = set()
    if isinstance(raw_variants, list):
        for index, value in enumerate(raw_variants):
            if not isinstance(value, dict):
                continue
            variant_title = _clean_title(value.get("title") or "", max_title)
            if not variant_title or not _is_content_specific(variant_title, reference):
                continue
            if is_generic_slop(variant_title):
                continue
            norm_t = _front_load_title(variant_title, primary_kw, max_title, context=ctx)[:YT_TITLE_MAX]
            if norm_t.casefold() in seen_variant_titles:
                continue
            seen_variant_titles.add(norm_t.casefold())
            variants.append({
                "id": str(value.get("id") or f"variant_{index}"),
                "title": norm_t,
                "angle": str(value.get("angle") or "Distinct angle")[:60],
            })
            if len(variants) == 3:
                break

    if len(variants) < 2:
        variants = list(fallback["title_variants"])
    if not any(item["title"].casefold() == title.casefold() for item in variants):
        direct_idx = next((idx for idx, item in enumerate(variants) if item.get("id") == "direct"), None)
        if direct_idx is not None:
            variants[direct_idx] = {
                "id": "direct",
                "title": title,
                "angle": variants[direct_idx].get("angle") or "Direct Impact",
            }
            if direct_idx != 0:
                variants.insert(0, variants.pop(direct_idx))
        else:
            variants.insert(0, {"id": "direct", "title": title, "angle": "Direct Impact"})

    existing_titles = {item["title"].casefold() for item in variants}
    existing_ids = {item["id"] for item in variants}
    for fb_var in fallback["title_variants"]:
        if len(variants) >= 3:
            break
        if fb_var["title"].casefold() not in existing_titles and fb_var["id"] not in existing_ids:
            variants.append(fb_var)
            existing_titles.add(fb_var["title"].casefold())
            existing_ids.add(fb_var["id"])
    variants = _ensure_unique_variant_ids(variants[:3])

    # 3. Complementary Thumbnail Hook Options
    thumbnail_hooks = generate_thumbnail_hooks(
        title=title,
        hook=ctx.clip_hook or str(clip.get("hook") or ""),
        text=text,
        keywords=keywords,
        llm_hooks=raw.get("thumbnail_hooks"),
        avoid_titles=[v["title"] for v in variants],
    )

    # 4. Hashtags: 2-3 specific niche hashtags (+ optional strongly overlapping trend)
    niche_tags = _niche_hashtags(
        candidate_list("hashtags"),
        keywords,
        clip,
        text,
        limit=YT_NICHE_HASHTAGS_MAX,
        context=ctx,
    )
    trend_tags = _trending_hashtags(trending_topics, reference, niche_tags, limit=2)
    yt_niche_tags = list(niche_tags)
    for t_tag in trend_tags:
        if len(yt_niche_tags) >= YT_NICHE_HASHTAGS_MAX:
            break
        if t_tag.casefold() not in {x.casefold() for x in yt_niche_tags}:
            yt_niche_tags.append(t_tag)
    yt_niche_tags = yt_niche_tags[:YT_NICHE_HASHTAGS_MAX]

    bottom_hashtags = list(yt_niche_tags)
    if is_short and "shorts" not in {t.casefold() for t in bottom_hashtags}:
        bottom_hashtags.append("Shorts")

    trend_status = "unavailable" if trending_topics is None else (
        "empty-feed" if len(trending_topics) == 0 else (
            "matched" if len(trend_tags) >= 2 else (
                "partial" if trend_tags else "no-relevant-current-trends"
            )
        )
    )
    trend_checked_at = datetime.now(timezone.utc).isoformat() if trending_topics is not None else None

    # 5. Structured Description grounded in VideoContext
    fb_parts = str(fallback["youtube_description"]).split("\n\n")
    fb_above = fb_parts[0] if fb_parts else ""
    fb_overview = fb_parts[1] if len(fb_parts) > 1 and not fb_parts[1].startswith(("Chapters:", "Links &", "#")) else ""

    above_fold = re.sub(r"#\S*", "", str(raw.get("above_the_fold") or "")).strip()
    if not above_fold or not _is_content_specific(above_fold, reference) or is_generic_slop(above_fold):
        legacy_desc = re.sub(r"#\S*", "", str(raw.get("youtube_description") or "")).strip()
        if legacy_desc and _is_content_specific(legacy_desc, reference) and not is_generic_slop(legacy_desc):
            above_fold = _truncate(legacy_desc, 160)
        else:
            above_fold = fb_above
    else:
        above_fold = _truncate(above_fold, 165)

    detailed_overview = re.sub(r"#\S*", "", str(raw.get("detailed_overview") or "")).strip()
    if not detailed_overview or not _is_content_specific(detailed_overview, reference) or is_generic_slop(detailed_overview):
        detailed_overview = fb_overview

    chapters = generate_chapters(clip, text, segments=segments, llm_chapters=raw.get("chapters"))
    chapters_block = "\n".join(f"{c['time']} - {c['label']}" for c in chapters)

    sections = [
        above_fold,
        detailed_overview,
        f"Chapters:\n{chapters_block}",
    ]
    if credit_source and source_url and source_url.startswith("http"):
        sections.append(f"Links & Resources:\nFull video: {source_url}")

    hashtag_line = " ".join("#" + tag for tag in bottom_hashtags)
    if hashtag_line:
        sections.append(hashtag_line)

    description = "\n\n".join(part for part in sections if part.strip())[:YT_DESC_MAX]

    # 6. YouTube Tags: 8-15 high-precision tags (primary -> variations -> alternates -> misspellings)
    ref_tokens = _tokens(reference)
    llm_alternates = [
        " ".join(val.lower().split()).strip()
        for val in candidate_list("alternate_names")
        if _is_relevant(val, reference) and not _is_spam_tag(val)
    ]
    deterministic_alternates = _generate_alternate_names(primary_kw, keywords)
    llm_misspellings = [
        " ".join(val.lower().split()).strip()
        for val in candidate_list("misspellings")
        if _is_plausible_variant(val, ref_tokens)
    ]
    top_single_tokens = _top_keywords(text, 8)
    deterministic_misspellings = _generate_misspellings([*top_single_tokens, primary_kw, *keywords[:4]])

    youtube_tags: List[str] = []
    used_chars = 0
    seen_yt_tags: set[str] = set()

    def _add_yt_tags(candidates: Sequence[str], max_to_add: int) -> None:
        nonlocal used_chars
        added = 0
        for value in candidates:
            if len(youtube_tags) >= YT_TAGS_TARGET_MAX or added >= max_to_add:
                break
            clean = " ".join(str(value).lower().replace("#", "").split()).strip()
            if not clean or len(clean) < 3 or _is_spam_tag(clean) or clean in seen_yt_tags:
                continue
            projected = used_chars + len(clean) + (1 if youtube_tags else 0)
            if projected > YT_TAGS_CHARS_MAX:
                continue
            seen_yt_tags.add(clean)
            youtube_tags.append(clean)
            used_chars = projected
            added += 1

    _add_yt_tags([primary_kw], 1)
    variation_pool = list(keywords) + _topic_phrases(text, n=12, context=ctx)
    _add_yt_tags(variation_pool, 7)
    _add_yt_tags(llm_alternates + deterministic_alternates, 3)
    _add_yt_tags(llm_misspellings + deterministic_misspellings, 4)
    _add_yt_tags(
        variation_pool + llm_alternates + deterministic_alternates + llm_misspellings + deterministic_misspellings,
        YT_TAGS_TARGET_MAX,
    )

    # 7. Instagram Reels Caption + 3-5 Specific Niche Hashtags
    instagram_tags = _niche_hashtags(
        candidate_list("hashtags"),
        keywords,
        clip,
        text,
        limit=IG_HASHTAGS_MAX,
        context=ctx,
    )
    if len(instagram_tags) < 3:
        for extra in build_clean_hashtags([], ctx, keywords, limit=IG_HASHTAGS_MAX):
            if extra.casefold() not in {t.casefold() for t in instagram_tags}:
                instagram_tags.append(extra)
            if len(instagram_tags) >= IG_HASHTAGS_MAX:
                break
    instagram_tags = instagram_tags[:IG_HASHTAGS_MAX]

    instagram_caption = str(raw.get("instagram_caption") or "").strip()
    instagram_caption = re.sub(r"#\w+", "", instagram_caption).strip()
    if not instagram_caption or not _is_content_specific(instagram_caption, reference) or is_generic_slop(instagram_caption):
        instagram_caption = str(fallback["instagram_caption"])
    instagram_caption = _truncate(instagram_caption, IG_CAPTION_MAX - 120)
    if instagram_tags:
        instagram_caption += "\n\n" + " ".join("#" + tag for tag in instagram_tags)

    mobile_front_loaded = _is_front_loaded(title, primary_kw)

    try:
        from seo.stages.s3_hashtags import build_hashtag_pool

        pool_topic_data = {
            "main_topic": primary_kw,
            "source_title": ctx.clean_source_title,
            "entities": list(dict.fromkeys([*ctx.entities, *raw.get("alternate_names", [])]))[:10],
            "category": ctx.category,
        }
        pool_research = {
            "trending_now": [
                {"query": str(t.get("title") or t.get("query") or ""), "traffic": "trending"}
                for t in (trending_topics or [])
                if isinstance(t, dict)
            ],
            "autocomplete": [{"suggestions": keywords}],
            "top_recent_videos": [],
            "web": [],
        }
        pool_keywords = {
            "primary_keyword": primary_kw,
            "secondary_keywords": keywords[1:4],
            "longtail": keywords[4:8],
        }
        pool, trending_conf, pool_warnings = build_hashtag_pool(
            pool_topic_data, pool_research, pool_keywords, transcript_text=text, llm=None
        )
    except Exception as exc:
        logger.debug("[seo] hashtag pool construction error: %s", exc)
        pool = {
            "topic": [{"tag": f"#{t}", "source": "topic", "reason": "Relevant clip topic"} for t in (yt_niche_tags * 4)[:10]],
            "trending": [{"tag": f"#{t}", "source": "trending", "reason": "Trending topic"} for t in (trend_tags * 10)[:10]],
            "adjacent": [{"tag": f"#{t}", "source": "adjacent", "reason": "Adjacent clip topic"} for t in (instagram_tags * 3)[:10]],
        }
        trending_conf = "high" if trend_tags else "low"
        pool_warnings = []

    title_alts = [v["title"] for v in variants[1:]]
    for cand_var in fallback["title_variants"]:
        if len(title_alts) >= 4:
            break
        if cand_var["title"] not in title_alts and cand_var["title"] != title:
            title_alts.append(cand_var["title"])
    title_alts = title_alts[:4]

    return {
        # Section 5 Official Schema
        "title": title,
        "title_alternatives": title_alts,
        "description": description,
        "hidden_tags": youtube_tags,
        "hashtag_pool": pool,
        "platform_output": {
            "youtube_shorts": {
                "hashtags": [f"#{t}" if not str(t).startswith("#") else str(t) for t in yt_niche_tags],
                "description_final": description,
                "tags_field": ", ".join(youtube_tags),
            },
            "instagram_reels": {
                "caption_final": instagram_caption[:IG_CAPTION_MAX],
            },
        },
        "research_summary": {
            "primary_keyword": primary_kw,
            "secondary_keywords": keywords[1:4],
            "providers_used": ["google_trends_rss"] if trending_topics is not None else [],
        },
        "trending_confidence": trending_conf,
        "warnings": pool_warnings,

        # Backward compatibility
        "primary_keyword": primary_kw,
        "youtube": {
            "title": title,
            "title_variants": variants,
            "selected_variant": variants[0]["id"] if variants else "direct",
            "description": description,
            "tags": youtube_tags,
            "chapters": chapters,
        },
        "instagram": {
            "caption": instagram_caption[:IG_CAPTION_MAX],
            "hashtags": instagram_tags,
        },
        "title_variants": variants,
        "selected_title_variant": variants[0]["id"] if variants else "direct",
        "thumbnail_hooks": thumbnail_hooks,
        "hashtags": yt_niche_tags,
        "hashtag_groups": {
            "niche": yt_niche_tags,
            "relevant": yt_niche_tags,
            "trending": trend_tags,
            "format": ["Shorts"] if is_short else [],
        },
        "trend_source": "Google Trends RSS" if trending_topics is not None else None,
        "trend_region": trend_region.upper(),
        "trend_checked_at": trend_checked_at,
        "trend_status": trend_status,
        "keywords": keywords,
        "seo_audit": {
            "title_length": len(title),
            "mobile_front_loaded": mobile_front_loaded,
            "chapters_count": len(chapters),
            "starts_at_zero": bool(chapters and chapters[0]["time"] == "0:00"),
            "niche_hashtag_count": len(yt_niche_tags),
            "tags_count": len(youtube_tags),
            "tags_chars": used_chars,
            "title_thumbnail_distinct": all(
                _does_not_duplicate_title(h, title) for h in thumbnail_hooks.values()
            ),
        },
        "generated_by": "llm" if raw else "heuristic",
    }


try:
    from seo.pipeline import SEOPipeline, run_seo_pipeline
except ImportError:
    pass
