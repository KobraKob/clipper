import json
import pathlib
import tempfile
import unittest

from clipper.config import Settings
from clipper.publish import PublishError, _append_hashtags, build_youtube_body, publish_clip, upload_instagram
from clipper.seo import generate_metadata


class FakeLLM:
    def __init__(self, payload=None, fail=False):
        self.payload, self.fail = payload, fail

    def complete_json(self, prompt, tier="strong"):
        if self.fail:
            raise RuntimeError("quota")
        return self.payload


CLIP = {"title": "Money mistake", "hook": "Never do this with your savings"}
TEXT = "never keep all your savings in one account because inflation quietly eats savings every year"


class TestSeo(unittest.TestCase):
    def test_llm_metadata_limits_and_sanitization(self):
        llm = FakeLLM({
            "primary_keyword": "savings inflation",
            "youtube_title": "INSANE SAVINGS INFLATION SECRET YOU MUST SEE!!! #viral",
            "youtube_description": "Desc line about savings and inflation.",
            "above_the_fold": "Why inflation quietly drains your savings account every year.",
            "detailed_overview": "Learn how inflation erodes idle cash and what savings strategy protects purchasing power.",
            "keywords": ["savings inflation", "inflation savings", "bank account"],
            "hashtags": ["#Finance", "#SavingsTips", "#viral", "#fyp", "#trending", "#video"],
            "alternate_names": ["cash inflation", "savings erosion"],
            "misspellings": ["saveings inflaton", "unrelatedspam"],
            "thumbnail_hooks": {
                "option_a": "SAVINGS INFLATION SECRET",  # duplicates title -> must be replaced!
                "option_b": "1 ACCOUNT VS 3",
                "option_c": "HIDDEN COST",
            },
            "instagram_caption": "Hook about savings and inflation\n\n#viral #fyp #SavingsTips",
        })
        m = generate_metadata(CLIP, TEXT, llm=llm, source_url="https://youtu.be/abc", is_short=True)
        title = m["youtube"]["title"]
        self.assertLessEqual(len(title), 100)
        self.assertNotIn("INSANE", title)
        self.assertNotIn("!!!", title)
        self.assertNotIn("#", title)
        self.assertIn("Full video: https://youtu.be/abc", m["youtube"]["description"])
        self.assertIn("0:00 - ", m["youtube"]["description"])
        self.assertIn("#Shorts", m["youtube"]["description"])
        self.assertLessEqual(len(m["hashtags"]), 3)
        self.assertNotIn("Viral", m["hashtags"])
        self.assertNotIn("Fyp", m["hashtags"])
        self.assertNotIn("Trending", m["hashtags"])
        self.assertLessEqual(m["instagram"]["caption"].count("#"), 5)
        self.assertNotIn("#viral", m["instagram"]["caption"].lower())
        self.assertNotIn("#fyp", m["instagram"]["caption"].lower())
        self.assertTrue(m["seo_audit"]["title_thumbnail_distinct"])
        self.assertTrue(m["seo_audit"]["starts_at_zero"])
        self.assertLessEqual(sum(len(t) for t in m["youtube"]["tags"]) + len(m["youtube"]["tags"]), 460)
        self.assertNotIn("unrelatedspam", m["youtube"]["tags"])
        self.assertEqual(m["generated_by"], "llm")

    def test_fallback_when_llm_fails(self):
        m = generate_metadata(CLIP, TEXT, llm=FakeLLM(fail=True))
        self.assertEqual(m["generated_by"], "heuristic")
        self.assertTrue(m["youtube"]["title"])
        self.assertTrue(any("savings" in kw for kw in m["keywords"]))
        self.assertIn("0:00 - ", m["youtube"]["description"])
        # Includes deterministic misspellings / phonetic variants for search tags
        self.assertTrue(any(t in m["youtube"]["tags"] for t in ("saveings", "inflaton", "infaltion", "saving")))

    def test_title_variant_ids_stay_unique_when_direct_title_is_inserted(self):
        llm = FakeLLM({
            "youtube_title": "Inflation Drains Savings Faster Than You Think",
            "title_variants": [
                {"id": "direct", "title": "Why Inflation Hurts Your Savings Account", "angle": "Direct"},
                {"id": "curiosity", "title": "The Savings Habit Inflation Quietly Punishes", "angle": "Curiosity"},
                {"id": "question", "title": "How Inflation Shrinks Savings Over Time", "angle": "Question"},
            ],
        })

        metadata = generate_metadata(CLIP, TEXT, llm=llm)
        variants = metadata["title_variants"]
        ids = [variant["id"] for variant in variants]

        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(ids[0], "direct")
        self.assertEqual(metadata["selected_title_variant"], ids[0])

    def test_metadata_has_niche_hashtags_and_overlapping_trends_without_spam(self):
        trends = [
            {"title": "Savings and inflation analysis"},
            {"title": "Football championship final"},
        ]
        meta = generate_metadata(CLIP, TEXT, llm=None, trending_topics=trends, trend_region="IN", is_short=False)
        groups = meta["hashtag_groups"]
        self.assertGreaterEqual(len(groups["niche"]), 2)
        self.assertLessEqual(len(groups["niche"]), 3)
        self.assertEqual(groups["format"], [])
        self.assertIn("SavingsAndInflationAnalysis", groups["trending"])
        self.assertNotIn("FootballChampionshipFinal", groups["trending"])
        self.assertNotIn("#Shorts", meta["youtube"]["description"])
        self.assertLessEqual(len(meta["hashtags"]), 3)
        self.assertEqual(len(meta["hashtags"]), len(set(tag.casefold() for tag in meta["hashtags"])))
        self.assertLessEqual(meta["instagram"]["caption"].count("#"), 5)

    def test_empty_transcript_fallback_is_safe(self):
        meta = generate_metadata({"title": "Himalayas Travel Guide", "hook": "What nobody tells you"}, "", llm=None)
        self.assertTrue(meta["youtube"]["title"])
        self.assertIn("0:00 - ", meta["youtube"]["description"])
        self.assertEqual(len(meta["thumbnail_hooks"]), 3)

    def test_missing_live_trends_are_reported_as_unavailable(self):
        meta = generate_metadata(CLIP, TEXT, llm=None)
        self.assertEqual(meta["trend_status"], "unavailable")
        self.assertIsNone(meta["trend_source"])
        self.assertEqual(meta["hashtag_groups"]["trending"], [])

    def test_unrelated_llm_seo_suggestions_are_rejected(self):
        llm = FakeLLM({
            "youtube_title": "Football Final: Incredible Goal",
            "youtube_description": "The football final has an incredible result.",
            "keywords": ["football", "soccer", "savings", "inflation"],
            "hashtags": ["FootballFinal", "Soccer", "SavingsTips", "Inflation"],
            "instagram_caption": "What a football match. Follow for more.",
        })
        meta = generate_metadata(CLIP, TEXT, llm=llm)
        self.assertNotIn("FootballFinal", meta["hashtags"])
        self.assertNotIn("Soccer", meta["hashtags"])
        self.assertTrue(any("Savings" in item or "Inflation" in item for item in meta["hashtags"]))
        self.assertNotIn("Football", meta["youtube"]["title"])
        self.assertIn("savings", meta["keywords"])

    def test_long_form_publish_body_does_not_force_shorts_tag(self):
        meta = generate_metadata(
            {"title": "Trip to the Mountains", "hook": "What nobody tells you before visiting the Himalayas", "duration": 42.0},
            "Most travelers underestimate altitude sickness above 3500 meters in Leh and Ladakh.",
            llm=None,
            is_short=False,
        )
        body = build_youtube_body(meta, Settings.create_custom(youtube_privacy="private"))
        self.assertNotIn("#shorts", body["snippet"]["description"].lower())

    def test_front_loading_quoted_caps_variants_and_chapters_edge_cases(self):
        llm = FakeLLM({
            "primary_keyword": "altitude sickness",
            "youtube_title": 'What Nobody Tells You Before Visiting "HIMALAYAS" For Altitude Sickness',
            "title_variants": [
                {"id": "direct", "title": "How Altitude Sickness Hits In Ladakh", "angle": "Direct Value"},
                {"id": "curiosity", "title": "The Ladakh Mistake Most Trekkers Make", "angle": "Curiosity Gap"},
                {"id": "question", "title": "Why Does Altitude Sickness Start Above 3500m?", "angle": "Stakes Question"},
            ],
            "chapters": [
                {"time": "0:00", "label": ""},  # invalid empty label at idx 0
                {"time": "0:12", "label": "Acclimatize for two days above"},
                {"time": "0:28", "label": "Drink electrolytes before climbing"},
            ],
        })
        clip = {"title": "Himalayas", "hook": "Avoid rushing up steep passes on day one", "duration": 45.0}
        text = "Most travelers underestimate altitude sickness above 3500 meters in Leh and Ladakh. Acclimatize for two days above base camp, drink electrolytes, and avoid rushing up steep passes on day one."
        meta = generate_metadata(clip, text, llm=llm, is_short=True)
        self.assertTrue(meta["seo_audit"]["mobile_front_loaded"])
        self.assertNotIn("HIMALAYAS", meta["youtube"]["title"])
        self.assertEqual(len(meta["title_variants"]), 3)
        self.assertEqual([v["id"] for v in meta["title_variants"]], ["direct", "curiosity", "question"])
        self.assertEqual(meta["youtube"]["chapters"][0]["time"], "0:00")
        self.assertFalse(meta["youtube"]["chapters"][0]["label"].lower().endswith("above"))
        # "day one" must not falsely trigger "1 VS MANY"
        self.assertNotEqual(meta["thumbnail_hooks"]["option_b"], "1 VS MANY")

        # Fallback must not produce "What Why ... Really Means"
        fb = generate_metadata(
            {"title": "Why Inflation Hurts Savings", "hook": "Why inflation hurts savings", "duration": 35.0},
            "Inflation silently reduces purchasing power on idle savings accounts every year.",
            llm=None,
        )
        for v in fb["title_variants"]:
            self.assertFalse(v["title"].startswith("What Why "))


class FakeResp:
    def __init__(self, data, status=200):
        self._d, self.status_code, self.text = data, status, json.dumps(data)

    def json(self):
        return self._d


class FakeHttp:
    def __init__(self):
        self.calls = []

    def post(self, url, **kw):
        self.calls.append(("POST", url))
        if url.endswith("/media"):
            return FakeResp({"id": "C1", "uri": "https://rupload.example/C1"})
        if url.endswith("/media_publish"):
            return FakeResp({"id": "M1"})
        return FakeResp({"success": True})

    def get(self, url, **kw):
        self.calls.append(("GET", url))
        if url.endswith("/M1"):
            return FakeResp({"permalink": "https://instagram.com/reel/M1"})
        return FakeResp({"status_code": "FINISHED"})


class TestPublish(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.video = pathlib.Path(self.tmp.name) / "c.mp4"
        self.video.write_bytes(b"x" * 10)
        self.meta = generate_metadata(CLIP, TEXT, llm=None)

    def tearDown(self):
        self.tmp.cleanup()

    def test_youtube_body(self):
        body = build_youtube_body(self.meta, Settings(), privacy="unlisted")
        self.assertEqual(body["status"]["privacyStatus"], "unlisted")
        self.assertIn("#shorts", body["snippet"]["description"].lower())

    def test_custom_hashtags_are_appended_without_duplicates(self):
        caption = _append_hashtags("My caption #One", ["#one", "Two Tag", "#Three"], 2200)
        self.assertEqual(caption, "My caption #One\n\n#TwoTag #Three")

    def test_youtube_body_default_privacy_is_private(self):
        # Private is the safest default for publishing generated content.
        body = build_youtube_body(self.meta, Settings())
        self.assertEqual(body["status"]["privacyStatus"], "private")

    def test_instagram_flow(self):
        s = Settings.create_custom(instagram_access_token="t", instagram_user_id="42")
        http = FakeHttp()
        out = upload_instagram(self.video, self.meta, s, poll_seconds=0, http=http)
        self.assertEqual(out["id"], "M1")
        self.assertEqual(out["url"], "https://instagram.com/reel/M1")
        self.assertEqual([c[0] for c in http.calls][:2], ["POST", "POST"])

    def test_instagram_requires_credentials(self):
        with self.assertRaises(PublishError):
            upload_instagram(self.video, self.meta, Settings.create_custom(instagram_access_token="", instagram_user_id=""))

    def test_publish_clip_records_errors_and_skips_published(self):
        clip = {"file": str(self.video), "seo": self.meta, "publish": {"youtube": {"status": "published"}}}
        s = Settings.create_custom(instagram_access_token="", instagram_user_id="")
        res = publish_clip(clip, ["youtube", "instagram"], s)
        self.assertEqual(res["youtube"]["status"], "published")
        self.assertEqual(res["instagram"]["status"], "error")


class TestVideoContextAndAntiSlop(unittest.TestCase):
    AVENGERS_SOURCE = {
        "source_video": "https://www.youtube.com/watch?v=avengers_doomsday",
        "source_title": "Avengers: Doomsday | Final Trailer | Discover it in Dolby Cinema",
        "source_channel": "Dolby",
        "source_description": "Team up and stand together. Avengers: Doomsday arrives in theaters December 18.",
        "source_categories": ["Entertainment"],
        "source_tags": ["Avengers", "Doomsday", "Marvel", "Dolby Cinema"],
    }

    AVENGERS_CLIPS = [
        (
            "How's he ever gonna know who we are unless Stephen Grant approaches. "
            "Do you think that boy doesn't know who you are? Every kid in this school knows who you are. "
            "Are you Steve Rogers?",
            "Why does it feel so wrong",
        ),
        (
            "But we didn't know those choices would have consequences. "
            "Holy crap, dad, were you a superhero? We were called the Avengers. "
            "There are six of us.",
            "Holy crap, dad, were you a superhero?",
        ),
        (
            "Put aside your petty squabbles. I don't know what half of you do. "
            "I don't even know who half of you are. If you can't find a way to stand together, "
            "then we're already dead.",
            "Put aside your petty squabbles",
        ),
    ]

    SLOP_PHRASES = (
        "what nobody tells you",
        "impacts you",
        "matter today",
        "rules you must know",
        "changes everything",
        "really works",
        "key breakdown",
        "practical takeaways you can apply right away",
        "highlights key moments with clear context",
    )

    FORBIDDEN_TAGS = {
        "hows",
        "holycrap",
        "consequencesholy",
        "livedstolen",
        "questionabout",
        "putaside",
        "avengersall",
        "december",
        "selfcare",
        "healthyhabits",
        "mindset",
        "lifestylebesttips",
    }

    def test_avengers_doomsday_clips_are_video_grounded_and_slop_free(self):
        from clipper.seo_grounding import extract_video_context, is_generic_slop

        for idx, (text, hook) in enumerate(self.AVENGERS_CLIPS, 1):
            clip = {**self.AVENGERS_SOURCE, "hook": hook, "duration": 34.0}
            ctx = extract_video_context(clip, text)
            self.assertEqual(ctx.category, "entertainment", f"clip {idx}")
            meta = generate_metadata(clip, text, llm=None, use_engine=False)

            adj_tags = {item["tag"].lower() for item in meta["hashtag_pool"]["adjacent"]}
            self.assertTrue({"#cinema", "#movies"} & adj_tags, f"expected entertainment tags, got {adj_tags}")
            title = meta["youtube"]["title"]
            self.assertIn("Avengers", title)
            self.assertFalse(is_generic_slop(title), f"slop title on clip {idx}: {title}")

            variant_titles = [v["title"] for v in meta["title_variants"]]
            self.assertEqual(len(variant_titles), 3)
            self.assertEqual(len({t.casefold() for t in variant_titles}), 3)
            for vt in variant_titles:
                self.assertFalse(is_generic_slop(vt), f"slop variant on clip {idx}: {vt}")
                for bad in self.SLOP_PHRASES:
                    self.assertNotIn(bad, vt.lower(), f"slop '{bad}' found in {vt}")

            desc = meta["youtube"]["description"]
            self.assertIn("Avengers: Doomsday", desc)
            for bad in self.SLOP_PHRASES:
                self.assertNotIn(bad, desc.lower(), f"slop '{bad}' found in description")

            all_tags = (
                list(meta["hashtags"])
                + list(meta["instagram"]["hashtags"])
                + [item["tag"].lstrip("#") for grp in meta["hashtag_pool"].values() for item in grp]
            )
            lowered_tags = {t.lower() for t in all_tags}
            for forbidden in self.FORBIDDEN_TAGS:
                self.assertNotIn(forbidden, lowered_tags, f"forbidden tag #{forbidden} on clip {idx}")

    def test_mock_llm_movie_title_accepted_and_slop_variant_filtered(self):
        llm = FakeLLM(
            payload={
                "primary_keyword": "avengers doomsday",
                "keywords": ["avengers doomsday", "steve rogers", "stephen grant"],
                "youtube_title": "Avengers: Doomsday — Are You Steve Rogers?",
                "title_variants": [
                    {"id": "direct", "angle": "Direct Hook", "title": "Avengers: Doomsday — Are You Steve Rogers?"},
                    {"id": "curiosity", "angle": "Curiosity Gap", "title": "What Nobody Tells You About Avengers"},
                    {"id": "question", "angle": "Bold Question", "title": "Does Stephen Grant Know Who Steve Rogers Is?"},
                ],
                "hashtags": ["AvengersDoomsday", "SteveRogers", "StephenGrant"],
                "above_the_fold": "From Avengers: Doomsday: Stephen Grant confronts Steve Rogers at school.",
                "detailed_overview": "A tense exchange asks whether everyone already recognizes Steve Rogers.",
                "instagram_caption": "That Steve Rogers reveal hit hard in the Avengers: Doomsday trailer.",
                "thumbnail_hooks": ["STEVE ROGERS", "FINAL TRAILER", "WHO ARE YOU"],
                "alternate_names": ["Marvel Avengers"],
                "misspellings": ["avengers domsday"],
            }
        )
        text, hook = self.AVENGERS_CLIPS[0]
        clip = {**self.AVENGERS_SOURCE, "hook": hook, "duration": 35.0}
        meta = generate_metadata(clip, text, llm=llm, use_engine=False)

        self.assertEqual(meta["youtube"]["title"], "Avengers: Doomsday — Are You Steve Rogers?")
        variants = meta["title_variants"]
        self.assertEqual(len(variants), 3)
        for v in variants:
            self.assertNotIn("what nobody tells you", v["title"].lower())

    def test_local_filename_fallback_grounds_metadata_without_source_title(self):
        from clipper.seo_grounding import infer_title_from_filename

        inferred = infer_title_from_filename(r"C:\Users\demo\Downloads\F1_Monaco_Qualifying_Highlights_1080p.mp4")
        self.assertEqual(inferred, "F1 Monaco Qualifying Highlights")

        clip = {
            "source_video": r"C:\Users\demo\Downloads\F1_Monaco_Qualifying_Highlights_1080p.mp4",
            "duration": 32.0,
        }
        text = "Charles Leclerc clips the barrier at the swimming pool chicane during Q3 lap in Monaco."
        meta = generate_metadata(clip, text, llm=None, use_engine=False)
        combined = f"{meta['youtube']['title']} {meta['youtube']['description']}".lower()
        self.assertIn("monaco", combined)
        self.assertNotIn("1080p", combined)


if __name__ == "__main__":
    unittest.main()
