import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  DEFAULT_DUAL_FOCUS_SETTINGS,
  cloneDualFocusSettings,
} from "../src/lib/dualFocusSchema.ts";
import {
  deleteJob,
  getJob,
  listDualFocusSources,
  rerenderClip,
  resolveDualFocusMediaFile,
} from "../src/lib/store.ts";
import { GET as getSourcesRoute } from "../src/app/api/dual-focus/sources/route.ts";
import { GET as getMediaRoute } from "../src/app/api/dual-focus/media/route.ts";
import { POST as postDualFocusRoute } from "../src/app/api/dual-focus-crop/route.ts";
import { POST as postVideoDualFocusRoute } from "../src/app/api/videos/[videoId]/dual-focus-crop/route.ts";
import { PATCH as patchJobDualFocusRoute } from "../src/app/api/jobs/[id]/dual-focus/route.ts";

function makeSyntheticUploadVideo(targetPath) {
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.5:size=640x360:rate=15",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.5",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      targetPath,
    ],
    { stdio: "pipe" },
  );
}

async function waitForJobCompletion(jobId, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await getJob(jobId);
    if (job && (job.status === "done" || job.status === "error")) {
      return job;
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for job ${jobId}`);
}

test("Dual Focus API routes validate, stream byte-ranges, deduplicate, render end-to-end, and enforce containment", async () => {
  const uploadsDir = path.resolve(process.cwd(), "..", "workdir", "uploads");
  fs.mkdirSync(uploadsDir, { recursive: true });
  const fileName = `${Date.now()}_test_dual_focus_source.mp4`;
  const uploadPath = path.join(uploadsDir, fileName);
  makeSyntheticUploadVideo(uploadPath);

  const createdJobIds = [];

  try {
    // 1. Sources endpoint lists upload without exposing raw OS paths
    const sourcesRes = await getSourcesRoute();
    assert.equal(sourcesRes.status, 200);
    const sourcesBody = await sourcesRes.json();
    const listed = sourcesBody.sources.find((s) => s.fileName === fileName);
    assert.ok(listed, "Uploaded file should be listed in /api/dual-focus/sources");
    assert.equal(JSON.stringify(listed).includes(":\\"), false);

    const directSources = await listDualFocusSources();
    assert.ok(directSources.some((s) => s.fileName === fileName));

    // 2. Path traversal and non-contained paths are rejected
    await assert.rejects(
      () => resolveDualFocusMediaFile({ sourceType: "upload", fileName: "../secrets.mp4" }),
      /Invalid video file reference/,
    );
    await assert.rejects(
      () => resolveDualFocusMediaFile({ sourceType: "upload", fileName: "missing_file.mp4" }),
      /could not be found/,
    );

    const badMediaRes = await getMediaRoute(
      new Request("http://localhost/api/dual-focus/media?sourceType=upload&fileName=../evil.mp4"),
    );
    assert.equal(badMediaRes.status, 400);

    // 3. Byte-range streaming works (206 Partial Content + 416 out-of-range)
    const rangeRes = await getMediaRoute(
      new Request(`http://localhost/api/dual-focus/media?sourceType=upload&fileName=${encodeURIComponent(fileName)}`, {
        headers: { Range: "bytes=0-63" },
      }),
    );
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
    assert.match(rangeRes.headers.get("content-range") || "", /^bytes 0-63\/\d+$/);
    const rangeBuf = await rangeRes.arrayBuffer();
    assert.equal(rangeBuf.byteLength, 64);

    const oobRangeRes = await getMediaRoute(
      new Request(`http://localhost/api/dual-focus/media?sourceType=upload&fileName=${encodeURIComponent(fileName)}`, {
        headers: { Range: "bytes=999999999-" },
      }),
    );
    assert.equal(oobRangeRes.status, 416);

    // 4. Invalid crop settings are rejected (400)
    const invalidSettings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
    invalidSettings.regions.a.x = 0.85;
    invalidSettings.regions.a.width = 0.4;
    const badRenderRes = await postDualFocusRoute(
      new Request("http://localhost/api/dual-focus-crop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceType: "upload",
          fileName,
          settings: invalidSettings,
        }),
      }),
    );
    assert.equal(badRenderRes.status, 400);

    // Tiny crop below probed source minimum is rejected even with fake client source dimensions
    const tinySettings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
    tinySettings.source = { width: 10000, height: 10000, duration: 9999 };
    tinySettings.regions.a.width = 0.005;
    const tinyRes = await postVideoDualFocusRoute(
      new Request(`http://localhost/api/videos/${encodeURIComponent(fileName)}/dual-focus-crop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: tinySettings }),
      }),
      { params: Promise.resolve({ videoId: encodeURIComponent(fileName) }) },
    );
    assert.equal(tinyRes.status, 400);

    // 5. Valid submission + idempotency key deduplication + end-to-end FFmpeg render
    const validSettings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
    validSettings.output = { width: 540, height: 960, fit: "cover" };
    validSettings.composition.layout = "stacked";
    const idempKey = `idem-${Date.now()}`;

    const firstRes = await postDualFocusRoute(
      new Request("http://localhost/api/dual-focus-crop", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempKey,
        },
        body: JSON.stringify({
          sourceType: "upload",
          fileName,
          settings: validSettings,
          videoEncoder: "libx264",
          loudnorm: true,
        }),
      }),
    );
    assert.equal(firstRes.status, 201);
    const firstBody = await firstRes.json();
    assert.ok(firstBody.jobId);
    assert.equal(firstBody.deduplicated, false);
    createdJobIds.push(firstBody.jobId);

    const dupRes = await postDualFocusRoute(
      new Request("http://localhost/api/dual-focus-crop", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempKey,
        },
        body: JSON.stringify({
          sourceType: "upload",
          fileName,
          settings: validSettings,
          videoEncoder: "libx264",
          loudnorm: true,
        }),
      }),
    );
    assert.equal(dupRes.status, 200);
    const dupBody = await dupRes.json();
    assert.equal(dupBody.jobId, firstBody.jobId);
    assert.equal(dupBody.deduplicated, true);

    // Second distinct job referencing the same upload via /api/videos/[videoId]/dual-focus-crop
    const pipSettings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
    pipSettings.composition.layout = "picture_in_picture";
    pipSettings.composition.primaryRegion = "b";
    pipSettings.output = { width: 540, height: 960, fit: "cover" };
    const secondRes = await postVideoDualFocusRoute(
      new Request(`http://localhost/api/videos/${encodeURIComponent(fileName)}/dual-focus-crop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          settings: pipSettings,
          videoEncoder: "libx264",
        }),
      }),
      { params: Promise.resolve({ videoId: encodeURIComponent(fileName) }) },
    );
    assert.equal(secondRes.status, 201);
    const secondBody = await secondRes.json();
    createdJobIds.push(secondBody.jobId);

    // Wait for both real Python + FFmpeg renders to finish
    const [doneJob1, doneJob2] = await Promise.all([
      waitForJobCompletion(firstBody.jobId),
      waitForJobCompletion(secondBody.jobId),
    ]);
    assert.equal(doneJob1.status, "done", `Job 1 failed: ${doneJob1.error}`);
    assert.equal(doneJob1.clips.length, 1);
    assert.equal(doneJob2.status, "done", `Job 2 failed: ${doneJob2.error}`);
    assert.equal(doneJob2.clips.length, 1);

    // Verify rendered output dimensions and audio via ffprobe
    const outFile1 = doneJob1.clips[0].file;
    assert.ok(outFile1 && fs.existsSync(outFile1));
    const probeJson = JSON.parse(
      execFileSync(
        "ffprobe",
        ["-v", "error", "-show_streams", "-show_entries", "format=duration", "-of", "json", outFile1],
        { encoding: "utf8" },
      ),
    );
    const vStream = probeJson.streams.find((s) => s.codec_type === "video");
    const aStreams = probeJson.streams.filter((s) => s.codec_type === "audio");
    assert.equal(vStream.width, 540);
    assert.equal(vStream.height, 960);
    assert.equal(aStreams.length, 1);
    assert.ok(Number(probeJson.format.duration) > 1.0);

    // 6. Updating draft settings on a job preserves the render snapshot file
    const snapshotPath = path.resolve(process.cwd(), "..", "workdir", firstBody.jobId, "dual_focus_settings.json");
    const snapshotBefore = fs.readFileSync(snapshotPath, "utf8");
    const draftUpdated = cloneDualFocusSettings(validSettings);
    draftUpdated.composition.layout = "equal_split";
    const patchRes = await patchJobDualFocusRoute(
      new Request(`http://localhost/api/jobs/${firstBody.jobId}/dual-focus`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: draftUpdated }),
      }),
      { params: Promise.resolve({ id: firstBody.jobId }) },
    );
    assert.equal(patchRes.status, 200);
    const patchedJob = await patchRes.json();
    assert.equal(patchedJob.dualFocusSettings.composition.layout, "equal_split");
    assert.equal(fs.readFileSync(snapshotPath, "utf8"), snapshotBefore);

    // 6b. Single-stream rerenderClip must reject Dual Focus clips cleanly
    await assert.rejects(
      () => rerenderClip(firstBody.jobId, "clip-1", 0, 1),
      /Dual Focus clips cannot be re-rendered/,
    );

    // 6c. Cut Studio enum validation & truncated moov-missing upload error handling
    const badStyleRes = await postDualFocusRoute(
      new Request("http://localhost/api/dual-focus-crop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceType: "upload",
          fileName,
          settings: validSettings,
          renderMode: "ai_clips",
          clipCount: 3,
          captionStyle: "not_a_real_style",
        }),
      }),
    );
    assert.equal(badStyleRes.status, 400);

    const truncatedFileName = `${Date.now()}_truncated_moov.mp4`;
    const truncatedPath = path.join(uploadsDir, truncatedFileName);
    const fullBytes = fs.readFileSync(uploadPath);
    fs.writeFileSync(truncatedPath, fullBytes.subarray(0, Math.min(fullBytes.length - 512, 1024)));
    try {
      const truncProbeRes = await postDualFocusRoute(
        new Request("http://localhost/api/dual-focus-crop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceType: "upload",
            fileName: truncatedFileName,
            settings: validSettings,
          }),
        }),
      );
      assert.equal(truncProbeRes.status, 400);
      const truncErrBody = await truncProbeRes.json();
      assert.match(truncErrBody.error, /incomplete or truncated.*moov metadata/i);
    } finally {
      fs.rmSync(truncatedPath, { force: true });
    }

    // 6d. Cut Studio overlay + social template options render end-to-end on single dual-focus
    const styledRes = await postDualFocusRoute(
      new Request("http://localhost/api/dual-focus-crop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceType: "upload",
          fileName,
          settings: validSettings,
          captions: false,
          captionStyle: "mint_pop",
          hookOverlay: true,
          progressBar: true,
          template: "headline",
          templateDisplayName: "Creator",
          templateHandle: "@creator",
          videoEncoder: "libx264",
          loudnorm: true,
        }),
      }),
    );
    assert.equal(styledRes.status, 201);
    const styledBody = await styledRes.json();
    createdJobIds.push(styledBody.jobId);
    assert.equal(styledBody.captionStyle, "mint_pop");
    assert.equal(styledBody.hookOverlay, true);
    assert.equal(styledBody.progressBar, true);
    assert.equal(styledBody.template, "headline");
    const doneStyled = await waitForJobCompletion(styledBody.jobId);
    assert.equal(doneStyled.status, "done", `Styled dual-focus failed: ${doneStyled.error}`);
    assert.equal(doneStyled.clips[0]?.template, "headline");
    assert.equal(doneStyled.clips[0]?.progressBar, true);

    // 7. Deleting job 1 must NOT delete upload because job 2 still references it
    await deleteJob(firstBody.jobId);
    createdJobIds.shift();
    assert.ok(fs.existsSync(uploadPath), "Shared upload must stay intact while job 2 exists");
  } finally {
    for (const id of createdJobIds) {
      await deleteJob(id).catch(() => undefined);
    }
    try {
      if (fs.existsSync(uploadPath)) fs.unlinkSync(uploadPath);
    } catch {
      // ignore cleanup error
    }
  }
});
