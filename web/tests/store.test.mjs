import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  createJob,
  deleteJob,
  getClipCoverFile,
  getJob,
  listJobs,
  patchClip,
  selectClipThumbnailOption,
  setJobClips,
} from "../src/lib/store.ts";
import { formatTimecode, hydrateJob } from "../src/lib/pipeline.ts";
import { readLogTail } from "../src/lib/logTail.ts";
import { CAPTION_STYLE_OPTIONS } from "../src/lib/captionStyles.ts";
import { normalizeTitleVariants } from "../src/lib/titleVariants.ts";

test("normalizeTitleVariants repairs duplicate or missing IDs deterministically", () => {
  const variants = normalizeTitleVariants([
    { id: "direct", title: "Primary title" },
    { id: "direct", title: "Duplicate direct title" },
    { id: "curiosity", title: "Curiosity title" },
    { title: "Missing ID title" },
  ]);

  assert.deepEqual(variants.map((variant) => variant.id), [
    "direct",
    "variant_2",
    "curiosity",
    "variant_4",
  ]);
  assert.equal(new Set(variants.map((variant) => variant.id)).size, variants.length);
});

test("caption picker exposes unique presets for every style category", () => {
  const ids = CAPTION_STYLE_OPTIONS.map((option) => option.key);
  assert.equal(new Set(ids).size, ids.length);
  for (const key of ["mint_pop", "creator_block", "retro_wave", "editorial", "typewriter", "sunset"]) {
    assert.ok(ids.includes(key), `missing caption style ${key}`);
  }
  assert.ok(CAPTION_STYLE_OPTIONS.some((option) => option.category === "bold"));
  assert.ok(CAPTION_STYLE_OPTIONS.some((option) => option.category === "minimal"));
  assert.ok(CAPTION_STYLE_OPTIONS.some((option) => option.category === "creative"));
});

test("readLogTail returns the requested final lines from a small log", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clipper-log-tail-"));
  const logFile = path.join(directory, "clipper.log");
  try {
    fs.writeFileSync(logFile, "first\nsecond\nthird\nfourth\n", "utf8");
    assert.equal(await readLogTail(logFile, 2), "third\nfourth");
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("readLogTail bounds large log reads and marks omitted history", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "clipper-large-log-"));
  const logFile = path.join(directory, "clipper.log");
  const lines = Array.from({ length: 20_000 }, (_, index) => `line-${String(index).padStart(5, "0")}`);
  try {
    fs.writeFileSync(logFile, lines.join("\n") + "\n", "utf8");
    const tail = await readLogTail(logFile, 4);
    assert.ok(tail.startsWith("[... earlier log output omitted ...]\n"));
    assert.equal(tail.split("\n").slice(-4).join("\n"), "line-19996\nline-19997\nline-19998\nline-19999");
    assert.ok(!tail.includes("line-00000"));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("formatTimecode formats seconds correctly", () => {
  assert.equal(formatTimecode(0), "0:00");
  assert.equal(formatTimecode(59), "0:59");
  assert.equal(formatTimecode(60), "1:00");
  assert.equal(formatTimecode(125), "2:05");
  assert.equal(formatTimecode(3600), "60:00");
});

test("hydrateJob uses real progressInfo without simulating timers or inventing fake clips", () => {
  const job = {
    id: "job-test-real",
    source: "https://example.com/video.mp4",
    sourceKind: "url",
    clipCount: 3,
    provider: "local",
    vertical: true,
    captions: true,
    captionStyle: "bold_pop",
    layout: "fill",
    createdAt: Date.now(),
    startedAt: Date.now(),
    status: "running",
    clips: [],
    progressInfo: {
      stage: "score",
      percent: 55,
      message: "Scoring viral hooks...",
    },
  };

  const view = hydrateJob(job);
  assert.equal(view.stageId, "score");
  assert.equal(view.progress, 0.55);
  assert.equal(view.progressMessage, "Scoring viral hooks...");
  assert.equal(view.clips.length, 0); // Must NOT invent fake preview clips!
});

test("hydrateJob handles completed job with 0 clips truthfully", () => {
  const job = {
    id: "job-empty-done",
    source: "https://example.com/video.mp4",
    sourceKind: "url",
    clipCount: 3,
    provider: "local",
    vertical: true,
    captions: true,
    captionStyle: "bold_pop",
    layout: "fill",
    createdAt: Date.now(),
    startedAt: Date.now(),
    status: "done",
    clips: [],
  };

  const view = hydrateJob(job);
  assert.equal(view.status, "done");
  assert.equal(view.stageId, "done");
  assert.equal(view.progress, 1.0);
  assert.equal(view.clips.length, 0); // Zero clips preserved truthfully
});

test("createJob supports URLs without errors", async () => {
  const job = await createJob({
    sourceUrl: "https://www.youtube.com/watch?v=sample",
    clipCount: 3,
    provider: "groq",
    vertical: true,
    captions: true,
  });

  assert.ok(job.id);
  assert.equal(job.sourceKind, "url");
  assert.equal(job.provider, "groq");
  assert.equal(job.clipCount, 3);
  await deleteJob(job.id);
});

test("createJob supports gemini provider and validated llmModel selection", async () => {
  const job = await createJob({
    sourceUrl: "https://www.youtube.com/watch?v=gemini-sample",
    clipCount: 2,
    provider: "gemini",
    llmModel: "gemini-3.5-flash-lite",
    vertical: true,
    captions: true,
  });

  try {
    assert.ok(job.id);
    assert.equal(job.provider, "gemini");
    assert.equal(job.llmModel, "gemini-3.5-flash-lite");
  } finally {
    await deleteJob(job.id);
  }

  await assert.rejects(
    async () => {
      await createJob({
        sourceUrl: "https://www.youtube.com/watch?v=bad-model",
        clipCount: 2,
        provider: "gemini",
        llmModel: "--bad flag",
        vertical: true,
        captions: true,
      });
    },
    { message: /Choose a valid Gemini model identifier/ },
  );
});

test("createJob supports valid local file and rejects non-existent or disallowed files", async () => {
  // 1. Create a real temporary mp4 file
  const tmpDir = os.tmpdir();
  const uploadsDir = path.resolve(process.cwd(), "..", "workdir", "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  const validFile = path.join(uploadsDir, `test_${Date.now()}.mp4`);
  fs.writeFileSync(validFile, Buffer.from("fake-mp4-data"));

  try {
    const job = await createJob({
      sourceUrl: validFile,
      clipCount: 2,
      provider: "local",
      vertical: true,
      captions: false,
    });

    assert.ok(job.id);
    assert.equal(job.sourceKind, "file");
    assert.equal(job.source, validFile);
  } finally {
    try {
      fs.unlinkSync(validFile);
    } catch {
      // ignore cleanup
    }
  }

  // 2. Reject non-existent file
  await assert.rejects(
    async () => {
      await createJob({
        sourceUrl: path.join(uploadsDir, "non_existent_video_12345.mp4"),
        clipCount: 2,
        provider: "local",
        vertical: true,
        captions: false,
      });
    },
    { message: /could not be found/ }
  );

  // 3. Reject disallowed extension (e.g. .exe / .sh)
  await assert.rejects(
    async () => {
      await createJob({
        sourceUrl: "C:\\Windows\\notepad.exe",
        clipCount: 2,
        provider: "local",
        vertical: true,
        captions: false,
      });
    },
    { message: /Unsupported video file type/ }
  );
});

test("createJob rejects empty source", async () => {
  await assert.rejects(
    async () => {
      await createJob({
        sourceUrl: "",
        fileName: "",
        clipCount: 5,
        provider: "local",
        vertical: true,
        captions: true,
      });
    },
    { message: /Please specify a video URL or local file path/ }
  );
});

test("concurrent job creations serialize safely under mutex without race conditions", async () => {
  const promises = [1, 2, 3].map((n) =>
    createJob({
      sourceUrl: `https://example.com/video_${n}.mp4`,
      clipCount: 2,
      provider: "local",
      vertical: true,
      captions: false,
    })
  );

  const results = await Promise.all(promises);
  assert.equal(results.length, 3);
  const ids = new Set(results.map((r) => r.id));
  assert.equal(ids.size, 3);
});

test("patchClip updates clip kept and timestamps", async () => {
  const job = await createJob({
    sourceUrl: "https://sample.com/podcast.mp4",
    clipCount: 3,
    provider: "local",
    vertical: true,
    captions: true,
  });

  // Attach real clips for this job
  await setJobClips(job.id, [
    {
      id: "clip-1",
      title: "Hook clip",
      hook: "Listen",
      reason: "Energy",
      score: 85,
      start: 10,
      end: 40,
      text: "Transcript",
      kept: true,
    },
  ]);

  // Update via patchClip
  const updated = await patchClip(job.id, "clip-1", {
    kept: false,
    start: 50,
    end: 80,
  });

  const clip = updated.clips.find((c) => c.id === "clip-1");
  assert.ok(clip);
  assert.equal(clip.kept, false);
  assert.equal(clip.start, 50);
  assert.equal(clip.end, 80);
});

test("patchClip rejects invalid timestamp range (end <= start)", async () => {
  const job = await createJob({
    sourceUrl: "https://sample.com/lecture.mp4",
    clipCount: 2,
    provider: "local",
    vertical: true,
    captions: true,
  });

  await setJobClips(job.id, [
    {
      id: "clip-1",
      title: "Sample",
      hook: "H",
      reason: "R",
      score: 70,
      start: 10,
      end: 20,
      text: "T",
      kept: true,
    },
  ]);

  await assert.rejects(
    async () => {
      await patchClip(job.id, "clip-1", {
        start: 100,
        end: 90,
      });
    },
    { message: /End timestamp must be strictly greater than start timestamp/ }
  );
});

test("listJobs returns jobs sorted by createdAt descending", async () => {
  const jobs = await listJobs();
  assert.ok(Array.isArray(jobs));
  assert.ok(jobs.length > 0);
  for (let i = 0; i < jobs.length - 1; i++) {
    assert.ok(jobs[i].createdAt >= jobs[i + 1].createdAt);
  }
});

test("createJob stores chosen videoEncoder", async () => {
  const job = await createJob({
    sourceUrl: "https://example.com/nvenc.mp4",
    clipCount: 2,
    provider: "local",
    vertical: true,
    captions: true,
    videoEncoder: "h264_nvenc",
  });

  assert.equal(job.videoEncoder, "h264_nvenc");
  const fetched = await getJob(job.id);
  assert.equal(fetched.videoEncoder, "h264_nvenc");
});

test("deleteJob deletes job from store and returns true", async () => {
  const job = await createJob({
    sourceUrl: "https://example.com/delete-me.mp4",
    clipCount: 1,
    provider: "local",
    vertical: true,
    captions: false,
  });

  assert.ok(await getJob(job.id));
  const deleted = await deleteJob(job.id);
  assert.equal(deleted, true);
  assert.equal(await getJob(job.id), null);
});

test("selectClipThumbnailOption persists chosen thumbnail option and updates coverImage", async () => {
  const job = await createJob({
    sourceUrl: "https://example.com/thumbs.mp4",
    clipCount: 1,
    provider: "local",
    vertical: true,
    captions: false,
  });

  const outDir = path.resolve(process.cwd(), "..", "outputs", job.id);
  fs.mkdirSync(outDir, { recursive: true });
  const coverPath = path.join(outDir, "01_test_cover.jpg");
  const thumbAPath = path.join(outDir, "01_test_thumb_a.jpg");
  const thumbBPath = path.join(outDir, "01_test_thumb_b.jpg");
  fs.writeFileSync(coverPath, Buffer.from("img-a"));
  fs.writeFileSync(thumbAPath, Buffer.from("img-a"));
  fs.writeFileSync(thumbBPath, Buffer.from("img-b"));

  try {
    await setJobClips(job.id, [
      {
        id: "clip-1",
        title: "Thumbnail test clip",
        hook: "Hook",
        reason: "Reason",
        score: 88,
        start: 0,
        end: 25,
        text: "Transcript",
        kept: true,
        coverImage: coverPath,
        selectedThumbnailOption: "option_a",
        thumbnailOptions: [
          { id: "option_a", concept: "emotion_result", label: "Emotion + Result", hook_text: "FAST RESULT", file: thumbAPath },
          { id: "option_b", concept: "contrast_stakes", label: "Contrast / Stakes Split", hook_text: "HIGH STAKES", file: thumbBPath },
        ],
      },
    ]);

    const resolvedB = await getClipCoverFile(job.id, "clip-1", "option_b");
    assert.equal(resolvedB, fs.realpathSync(thumbBPath));

    const updated = await selectClipThumbnailOption(job.id, "clip-1", "option_b");
    const updatedClip = updated.clips.find((c) => c.id === "clip-1");
    assert.equal(updatedClip?.selectedThumbnailOption, "option_b");
    assert.equal(fs.readFileSync(coverPath, "utf8"), "img-b");

    // Regression: even if coverImage points to an option file or is absent, switching back must never overwrite thumb_b!
    await setJobClips(job.id, [
      {
        ...updatedClip,
        coverImage: thumbBPath,
      },
    ]);
    await selectClipThumbnailOption(job.id, "clip-1", "option_a");
    assert.equal(fs.readFileSync(thumbBPath, "utf8"), "img-b");
    assert.equal(fs.readFileSync(thumbAPath, "utf8"), "img-a");
    assert.equal(fs.readFileSync(coverPath, "utf8"), "img-a");
  } finally {
    await deleteJob(job.id);
  }
});

