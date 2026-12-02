import { NextResponse } from "next/server";
import { createReadStream } from "fs";
import { stat, unlink } from "fs/promises";
import { Readable } from "stream";
import { spawn } from "child_process";
import path from "path";
import os from "os";
import { getClipVideoFile, getJob, scheduleClip } from "@/lib/store";
import type { Platform } from "@/lib/types";

interface RouteParams {
  params: Promise<{ id: string; clipId: string }>;
}

const BUCKET = "scheduled-videos";
const MAX_CLOUD_VIDEO_BYTES = 1024 * 1024 * 1024; // 1 GB hard limit
const MAX_DIRECT_UPLOAD_BYTES = 48 * 1024 * 1024; // 48 MB limit to stay safely below Supabase Free Tier 50MB cap
const MIN_FUTURE_SCHEDULE_MS = 2 * 60_000; // 2 minutes

type ProgressCallback = (progress: number, message: string) => void;

function supabaseConfig() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error("Cloud publishing needs SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your local .env file.");
  }
  return { url: url.replace(/\/$/, ""), serviceKey };
}

/**
 * Compresses an oversized MP4 to fit comfortably under Supabase Storage 50MB free limit
 * using fast H.264 encoding with high visual quality (CRF 22) and dynamic bitrate capping.
 */
async function compressVideoForCloud(
  inputPath: string,
  targetDurationSeconds: number = 60,
): Promise<string> {
  const outputPath = path.join(
    os.tmpdir(),
    `cloud_opt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.mp4`,
  );

  // Target max 44MB so it comfortably fits under Supabase Storage 50MB limit
  const targetBytes = 44 * 1024 * 1024;
  const duration = Math.max(10, targetDurationSeconds);
  const targetTotalBps = (targetBytes * 8) / duration;
  const audioBps = 192 * 1000;
  const maxVideoBitrateKbps = Math.max(
    1500,
    Math.min(6000, Math.floor((targetTotalBps - audioBps) / 1000)),
  );
  const bufsizeKbps = maxVideoBitrateKbps * 2;

  return new Promise((resolve, reject) => {
    const args = [
      "-y",
      "-i", inputPath,
      "-c:v", "libx264",
      "-preset", "veryfast",
      "-crf", "22",
      "-maxrate", `${maxVideoBitrateKbps}k`,
      "-bufsize", `${bufsizeKbps}k`,
      "-c:a", "aac",
      "-b:a", "192k",
      "-movflags", "+faststart",
      outputPath,
    ];

    const child = spawn("ffmpeg", args, {
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    });

    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("close", (code) => {
      if (code === 0) {
        resolve(outputPath);
      } else {
        reject(new Error(`Video compression failed (code ${code}): ${stderr.slice(-300)}`));
      }
    });

    child.on("error", (err) => {
      reject(new Error(`Failed to start FFmpeg: ${err.message}`));
    });
  });
}

async function cloudSchedule(
  jobId: string,
  clipId: string,
  platform: Platform | "both",
  scheduledAtIso: string,
  onProgress?: ProgressCallback,
) {
  const report = (progress: number, message: string) => {
    onProgress?.(progress, message);
  };

  report(5, "Validating schedule time and clip details…");
  const scheduledAt = new Date(scheduledAtIso);
  if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.getTime() < Date.now() + MIN_FUTURE_SCHEDULE_MS) {
    throw new Error("Choose a publishing time at least two minutes in the future.");
  }

  const { url, serviceKey } = supabaseConfig();
  const job = await getJob(jobId);
  if (!job) throw new Error("Job not found.");
  const clip = job.clips.find((item) => item.id === clipId);
  if (!clip) throw new Error("Clip not found.");
  if (!clip.kept) throw new Error("Keep this clip before scheduling it.");
  if (!clip.seo?.youtube?.title && !clip.seo?.instagram?.caption) {
    throw new Error("Add publishing title or caption before scheduling this clip.");
  }

  report(10, "Verifying rendered video file…");
  const originalFilePath = await getClipVideoFile(jobId, clipId);
  if (!originalFilePath) throw new Error("The rendered clip file is missing. Re-render or export it locally first.");
  const origStat = await stat(originalFilePath);
  if (origStat.size <= 0 || origStat.size > MAX_CLOUD_VIDEO_BYTES) {
    throw new Error("Cloud publishing supports finished MP4 files up to 1 GB.");
  }

  report(15, "Checking existing queued dispatches…");
  const platforms: Platform[] = platform === "both" ? ["youtube", "instagram"] : [platform];
  const filter = platforms.join(",");
  const existingUrl = new URL(`${url}/rest/v1/scheduled_posts`);
  existingUrl.searchParams.set("job_id", `eq.${jobId}`);
  existingUrl.searchParams.set("clip_id", `eq.${clipId}`);
  existingUrl.searchParams.set("platform", `in.(${filter})`);
  existingUrl.searchParams.set("status", "in.(queued,processing,scheduled,published)");
  existingUrl.searchParams.set("select", "id,platform,status");
  const existing = await fetch(existingUrl, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
    cache: "no-store",
  });
  if (!existing.ok) throw new Error(`Could not check existing schedules: ${await existing.text()}`);
  const existingRows = await existing.json();
  if (Array.isArray(existingRows) && existingRows.length) {
    throw new Error("This clip already has an active or published cloud schedule. Cancel it before scheduling again.");
  }

  let uploadFilePath = originalFilePath;
  let uploadStat = origStat;
  let tempCompressedFile: string | null = null;

  // Auto-optimize video if larger than 48MB (Supabase Free limit is 50MB)
  if (origStat.size > MAX_DIRECT_UPLOAD_BYTES) {
    const origMb = (origStat.size / (1024 * 1024)).toFixed(1);
    report(20, `Optimizing video for cloud upload (${origMb} MB -> under 48 MB)…`);
    try {
      const clipDuration = Math.max(10, (clip.end && clip.start ? clip.end - clip.start : 60));
      tempCompressedFile = await compressVideoForCloud(originalFilePath, clipDuration);
      uploadFilePath = tempCompressedFile;
      uploadStat = await stat(tempCompressedFile);
      const optMb = (uploadStat.size / (1024 * 1024)).toFixed(1);
      report(35, `Video optimized: ${origMb} MB reduced to ${optMb} MB.`);
    } catch (compressErr) {
      console.warn("Video compression failed, will attempt direct upload:", compressErr);
      uploadFilePath = originalFilePath;
      uploadStat = origStat;
    }
  } else {
    report(30, "Video size is ready for direct cloud upload.");
  }

  report(35, "Connecting to Supabase Storage…");
  const storagePath = `${jobId}/${clipId}/${crypto.randomUUID()}.mp4`;
  const encodedPath = storagePath.split("/").map(encodeURIComponent).join("/");

  try {
    let uploadedBytes = 0;
    const totalBytes = uploadStat.size;
    const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);

    const progressTracker = new TransformStream({
      transform(chunk: Uint8Array, controller) {
        uploadedBytes += chunk.byteLength;
        const uploadPercent = Math.min(99, Math.round((uploadedBytes / totalBytes) * 100));
        // Map uploadPercent (0-100) to overall progress (35% to 90%)
        const overallProgress = Math.round(35 + uploadPercent * 0.55);
        const uploadedMb = (uploadedBytes / (1024 * 1024)).toFixed(1);
        report(overallProgress, `Uploading to Supabase: ${uploadPercent}% (${uploadedMb} / ${totalMb} MB)…`);
        controller.enqueue(chunk);
      },
    });

    const fileStream = Readable.toWeb(createReadStream(uploadFilePath)) as ReadableStream<Uint8Array>;
    const monitoredStream = fileStream.pipeThrough(progressTracker);

    const upload = await fetch(`${url}/storage/v1/object/${BUCKET}/${encodedPath}`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "video/mp4",
        "Content-Length": String(uploadStat.size),
        "x-upsert": "false",
      },
      body: monitoredStream,
      duplex: "half",
    } as RequestInit & { duplex: "half" });

    if (!upload.ok) {
      const errText = await upload.text();
      if (upload.status === 413 || errText.includes("EntityTooLarge") || errText.includes("Payload too large")) {
        throw new Error(
          "Video file exceeds Supabase Storage maximum allowed size (50 MB limit on Free tier). Please check your Supabase Storage settings."
        );
      }
      throw new Error(`Could not upload finished video to Supabase Storage: ${errText.slice(0, 300)}`);
    }

    report(92, "Recording dispatch schedule in cloud queue…");
    const metadata = {
      youtube: clip.seo?.youtube ?? {},
      instagram: clip.seo?.instagram ?? {},
      hashtags: clip.seo?.hashtags ?? [],
    };
    const rows = platforms.map((target) => ({
      job_id: jobId,
      clip_id: clipId,
      platform: target,
      scheduled_at: scheduledAt.toISOString(),
      status: "queued",
      storage_path: storagePath,
      metadata,
    }));

    const insert = await fetch(`${url}/rest/v1/scheduled_posts`, {
      method: "POST",
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "return=representation",
      },
      body: JSON.stringify(rows),
    });

    if (!insert.ok) {
      await fetch(`${url}/storage/v1/object/${BUCKET}/${encodedPath}`, {
        method: "DELETE",
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
      }).catch(() => undefined);
      throw new Error(`Could not save cloud publishing schedule: ${(await insert.text()).slice(0, 300)}`);
    }

    report(98, "Updating local clip schedule state…");
    const updatedClip = {
      ...clip,
      schedule: { status: "scheduled" as const, platform, scheduled_at: scheduledAt.toISOString() },
    };
    return { ...job, clips: job.clips.map((item) => (item.id === clipId ? updatedClip : item)) };
  } finally {
    if (tempCompressedFile) {
      await unlink(tempCompressedFile).catch(() => undefined);
    }
  }
}

export async function POST(req: Request, { params }: RouteParams) {
  const { id, clipId } = await params;
  const url = new URL(req.url);
  const wantsStream =
    url.searchParams.get("stream") === "1" ||
    req.headers.get("accept")?.includes("application/x-ndjson");

  let body: { platform?: Platform | "both"; scheduledAtIso?: string } = {};
  try {
    body = (await req.json()) as { platform?: Platform | "both"; scheduledAtIso?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON request body." }, { status: 400 });
  }

  const platform = body.platform || "youtube";
  const scheduledAtIso = body.scheduledAtIso;

  if (!scheduledAtIso) {
    return NextResponse.json({ error: "scheduledAtIso timestamp is required." }, { status: 400 });
  }

  if (wantsStream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const sendProgress = (progress: number, message: string) => {
          try {
            controller.enqueue(
              encoder.encode(JSON.stringify({ progress, message }) + "\n"),
            );
          } catch {
            // Client stream disconnected
          }
        };

        try {
          const isCloud = process.env.CLOUD_PUBLISHING_ENABLED === "true";
          let job;
          if (isCloud) {
            job = await cloudSchedule(id, clipId, platform, scheduledAtIso, sendProgress);
          } else {
            sendProgress(25, "Scheduling clip via local publisher…");
            job = await scheduleClip(id, clipId, platform, scheduledAtIso);
          }

          sendProgress(100, "Scheduled successfully!");
          controller.enqueue(
            encoder.encode(
              JSON.stringify({ progress: 100, message: "Scheduled successfully!", job }) + "\n",
            ),
          );
          controller.close();
        } catch (err) {
          const message = err instanceof Error ? err.message : "Failed to schedule clip";
          try {
            controller.enqueue(encoder.encode(JSON.stringify({ error: message }) + "\n"));
            controller.close();
          } catch {
            // Stream already closed
          }
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Non-streaming fallback
  try {
    const job =
      process.env.CLOUD_PUBLISHING_ENABLED === "true"
        ? await cloudSchedule(id, clipId, platform, scheduledAtIso)
        : await scheduleClip(id, clipId, platform, scheduledAtIso);
    return NextResponse.json(job);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to schedule clip";
    const status = message === "Job not found." || message === "Clip not found." ? 404 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
