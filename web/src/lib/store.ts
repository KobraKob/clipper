import { execFile, spawn } from "child_process";
import { openSync, closeSync, promises as fs } from "fs";
import path from "path";
import { promisify } from "util";
import { validateDualFocusSettings, type DualFocusCropSettings } from "./dualFocusSchema";
import { hydrateJob } from "./pipeline";
import type {
  Clip,
  CreateDualFocusJobInput,
  CreateJobInput,
  DualFocusRenderMode,
  DualFocusSourceOption,
  Job,
  JobView,
  Platform,
  ProgressInfo,
  Provider,
  SocialTemplate,
  VideoEncoder,
} from "./types";
import { normalizeTitleVariants } from "./titleVariants";
import { readLogTail } from "./logTail";

const execFileAsync = promisify(execFile);

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), ".data");
const DATA_FILE = path.join(DATA_DIR, "jobs.json");
const WORKDIR_DIR_ENV = process.env.WORKDIR_DIR;
const OUTPUTS_DIR_ENV = process.env.OUTPUTS_DIR;
const PYTHON = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

const ALLOWED_VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".flv"]);
const ALLOWED_SOUNDTRACK_EXTS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);
const ALLOWED_CAPTION_STYLES = new Set([
  "bold_pop", "beast", "one_word", "highlight_box", "neon", "karaoke", "clean",
  "mint_pop", "creator_block", "retro_wave", "editorial", "typewriter", "sunset",
]);
const ALLOWED_SOCIAL_TEMPLATES = new Set(["none", "x", "instagram", "headline"]);

/** Mutex ensuring all reads and mutations of jobs.json are atomic and strictly serialized. */
class Mutex {
  private queue = Promise.resolve();

  async runExclusive<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void = () => {};
    const lockPromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const currentQueue = this.queue;
    this.queue = currentQueue.then(() => lockPromise);
    await currentQueue;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

const storeMutex = new Mutex();

const jobMutexes = new Map<string, Mutex>();
function runForJob<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
  let mutex = jobMutexes.get(jobId);
  if (!mutex) {
    mutex = new Mutex();
    jobMutexes.set(jobId, mutex);
  }
  return mutex.runExclusive(fn);
}

async function resolveRootDir(): Promise<string> {
  const current = process.cwd();
  try {
    const stat = await fs.stat(path.join(current, "clipper"));
    if (stat.isDirectory()) return current;
  } catch {
    // not in root
  }
  return path.resolve(current, "..");
}

async function resolveWorkDir(jobId: string): Promise<string> {
  if (WORKDIR_DIR_ENV) return path.join(WORKDIR_DIR_ENV, jobId);
  const root = await resolveRootDir();
  return path.join(root, "workdir", jobId);
}

async function resolveOutDir(jobId: string): Promise<string> {
  if (OUTPUTS_DIR_ENV) return path.join(OUTPUTS_DIR_ENV, jobId);
  const root = await resolveRootDir();
  return path.join(root, "outputs", jobId);
}

async function validateUploadedSoundtrack(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  if (!ALLOWED_SOUNDTRACK_EXTS.has(path.extname(resolved).toLowerCase())) {
    throw new Error("Soundtrack must be MP3, WAV, M4A, AAC, OGG or FLAC.");
  }

  const rootDir = await resolveRootDir();
  const allowedRoot = path.resolve(rootDir, "workdir", "soundtracks");
  const lexicalRelative = path.relative(allowedRoot, resolved);
  if (!lexicalRelative || lexicalRelative.startsWith("..") || path.isAbsolute(lexicalRelative)) {
    throw new Error("Soundtrack must be uploaded through Clipper.");
  }

  try {
    const realRoot = await fs.realpath(allowedRoot);
    if (realRoot !== allowedRoot) throw new Error("Upload directory must not be a symbolic link.");
    const realFile = await fs.realpath(resolved);
    const realRelative = path.relative(realRoot, realFile);
    if (!realRelative || realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
      throw new Error("Soundtrack path escapes the upload directory.");
    }
    const stat = await fs.stat(realFile);
    if (!stat.isFile()) throw new Error("Soundtrack path is not a regular file.");
    return realFile;
  } catch (error) {
    if (error instanceof Error && error.message.includes("Soundtrack")) throw error;
    throw new Error("Uploaded soundtrack file could not be found.");
  }
}

type RenderOptionInput = {
  provider?: string;
  llmModel?: string;
  captions?: boolean;
  captionStyle?: string;
  template?: string;
  templateDisplayName?: string;
  templateHandle?: string;
  videoEncoder?: string;
  trimSilence?: boolean;
  hookOverlay?: boolean;
  progressBar?: boolean;
  loudnorm?: boolean;
  soundtrackPath?: string;
  soundtrackVolume?: number;
  soundtrackMode?: "auto" | "manual";
  soundtrackStart?: number;
  soundtrackEnd?: number;
  soundtrackOverflow?: "trim" | "loop";
};

type NormalizedRenderOptions = {
  provider: Provider;
  llmModel?: string;
  captions: boolean;
  captionStyle: string;
  template: SocialTemplate;
  templateDisplayName: string;
  templateHandle: string;
  videoEncoder: VideoEncoder;
  trimSilence: boolean;
  hookOverlay: boolean;
  progressBar: boolean;
  loudnorm: boolean;
  soundtrackPath?: string;
  soundtrackVolume: number;
  soundtrackMode: "auto" | "manual";
  soundtrackStart: number;
  soundtrackEnd?: number;
  soundtrackOverflow: "trim" | "loop";
};

async function normalizeRenderOptions(
  input: RenderOptionInput,
  defaults: { defaultCaptions: boolean; defaultHookOverlay: boolean; strictEnums?: boolean; requireSoundtrackEndForManual?: boolean },
): Promise<NormalizedRenderOptions> {
  const soundtrackPath = input.soundtrackPath?.trim()
    ? await validateUploadedSoundtrack(input.soundtrackPath.trim())
    : undefined;
  const soundtrackMode = input.soundtrackMode === "manual" ? "manual" : "auto";
  if (soundtrackPath && soundtrackMode === "manual" && input.soundtrackOverflow !== "trim" && input.soundtrackOverflow !== "loop") {
    throw new Error("Choose whether manual soundtrack sections should be trimmed or looped.");
  }

  const rawStart = Number(input.soundtrackStart);
  const soundtrackStart = Number.isFinite(rawStart) ? Math.max(0, rawStart) : 0;
  const rawEnd = Number(input.soundtrackEnd);
  const soundtrackEnd = input.soundtrackEnd !== undefined && Number.isFinite(rawEnd) ? Math.max(0, rawEnd) : undefined;
  if (
    defaults.requireSoundtrackEndForManual &&
    soundtrackPath &&
    soundtrackMode === "manual" &&
    (soundtrackEnd === undefined || soundtrackEnd <= soundtrackStart)
  ) {
    throw new Error("Manual soundtrack selection requires an end time greater than the start time.");
  }

  let template: SocialTemplate = "none";
  if (input.template !== undefined) {
    if (ALLOWED_SOCIAL_TEMPLATES.has(input.template)) {
      template = input.template as SocialTemplate;
    } else if (defaults.strictEnums) {
      throw new Error("Choose a supported social template.");
    }
  }

  const templateDisplayName = String(input.templateDisplayName || "Your Name").trim().slice(0, 40) || "Your Name";
  const requestedHandle = String(input.templateHandle || "@yourhandle").replace(/\s+/g, "").slice(0, 32) || "@yourhandle";
  const templateHandle = requestedHandle.startsWith("@") ? requestedHandle : `@${requestedHandle.replace(/^@+/, "")}`;

  const requestedVolume = Number(input.soundtrackVolume ?? 0.18);
  const soundtrackVolume = Number.isFinite(requestedVolume) ? Math.min(0.4, Math.max(0.05, requestedVolume)) : 0.18;

  const validEncoders = new Set(["auto", "h264_nvenc", "libx264", "h264_qsv"]);
  const videoEncoder: VideoEncoder =
    input.videoEncoder && validEncoders.has(input.videoEncoder)
      ? (input.videoEncoder as VideoEncoder)
      : "auto";

  let captionStyle = "bold_pop";
  if (input.captionStyle !== undefined && input.captionStyle !== "") {
    if (defaults.strictEnums && !ALLOWED_CAPTION_STYLES.has(input.captionStyle)) {
      throw new Error("Choose a supported caption style.");
    }
    if (/^[a-z_]{2,30}$/.test(input.captionStyle)) {
      captionStyle = input.captionStyle;
    }
  }

  const provider: Provider =
    input.provider === "groq"
      ? "groq"
      : input.provider === "openrouter"
        ? "openrouter"
        : input.provider === "gemini"
          ? "gemini"
          : "local";

  let llmModel: string | undefined;
  if (provider === "gemini" && typeof input.llmModel === "string") {
    const trimmedModel = input.llmModel.trim();
    if (trimmedModel && trimmedModel !== "auto") {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,63}$/.test(trimmedModel)) {
        throw new Error("Choose a valid Gemini model identifier.");
      }
      llmModel = trimmedModel;
    }
  }

  return {
    provider,
    llmModel,
    captions: input.captions !== undefined ? Boolean(input.captions) : defaults.defaultCaptions,
    captionStyle,
    template,
    templateDisplayName,
    templateHandle,
    videoEncoder,
    trimSilence: Boolean(input.trimSilence),
    hookOverlay: input.hookOverlay !== undefined ? Boolean(input.hookOverlay) : defaults.defaultHookOverlay,
    progressBar: Boolean(input.progressBar),
    loudnorm: input.loudnorm !== false,
    soundtrackPath,
    soundtrackVolume,
    soundtrackMode,
    soundtrackStart,
    soundtrackEnd,
    soundtrackOverflow: input.soundtrackOverflow === "loop" ? "loop" : "trim",
  };
}

function appendCommonRenderArgs(args: string[], job: Job): void {
  if (job.llmModel && job.provider === "gemini") {
    args.push("--model", job.llmModel);
  }
  args.push("--caption-style", job.captionStyle || "bold_pop");
  args.push("--template", job.template || "none");
  args.push("--template-name", job.templateDisplayName || "Your Name");
  args.push("--template-handle", job.templateHandle || "@yourhandle");
  args.push(job.captions ? "--captions" : "--no-captions");
  if (job.videoEncoder && job.videoEncoder !== "auto") {
    args.push("--encoder", job.videoEncoder);
  }
  args.push(job.hookOverlay === false ? "--no-hook-overlay" : "--hook-overlay");
  args.push(job.progressBar ? "--progress-bar" : "--no-progress-bar");
  args.push(job.loudnorm === false ? "--no-loudnorm" : "--loudnorm");
  if (job.soundtrackPath) {
    args.push("--soundtrack", job.soundtrackPath);
    args.push("--soundtrack-volume", String(job.soundtrackVolume ?? 0.18));
    args.push("--soundtrack-mode", job.soundtrackMode || "auto");
    if (job.soundtrackMode === "manual") {
      args.push("--soundtrack-start", String(job.soundtrackStart ?? 0));
      args.push("--soundtrack-end", String(job.soundtrackEnd ?? 0));
      args.push("--soundtrack-overflow", job.soundtrackOverflow || "trim");
    }
  }
}

async function readJobs(): Promise<Job[]> {
  try {
    const raw = await fs.readFile(DATA_FILE, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error(`Invalid job store format in ${DATA_FILE}: expected an array.`);
    }
    return parsed as Job[];
  } catch (error) {
    // A missing file means a new store. Corruption or permission errors must not
    // silently become an empty store, or the next write could erase existing jobs.
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return [];
    }
    throw error;
  }
}

/** Atomic write via temporary file rename under mutex protection. */
async function writeJobs(jobs: Job[]): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tempFile = path.join(
    DATA_DIR,
    `jobs.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`,
  );
  await fs.writeFile(tempFile, JSON.stringify(jobs, null, 2), "utf8");
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await fs.rename(tempFile, DATA_FILE);
      return;
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as NodeJS.ErrnoException).code
          : "";
      if ((code === "EBUSY" || code === "EPERM") && attempt < 4) {
        await new Promise((resolve) => setTimeout(resolve, 35 * (attempt + 1)));
        continue;
      }
      await fs.unlink(tempFile).catch(() => undefined);
      throw error;
    }
  }
}

async function readProgress(jobId: string): Promise<ProgressInfo | undefined> {
  const workDir = await resolveWorkDir(jobId);
  const outDir = await resolveOutDir(jobId);

  const candidatePaths: string[] = [
    path.join(workDir, "progress.json"),
    path.join(outDir, "progress.json"),
  ];

  try {
    const entries = await fs.readdir(/*turbopackIgnore: true*/ workDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith("job_")) {
        candidatePaths.push(path.join(workDir, entry.name, "progress.json"));
      }
    }
  } catch {
    // workDir might not exist yet
  }

  for (const p of candidatePaths) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const raw = await fs.readFile(/*turbopackIgnore: true*/ p, "utf8");
        return JSON.parse(raw) as ProgressInfo;
      } catch (err: unknown) {
        if (
          attempt === 0 &&
          err &&
          typeof err === "object" &&
          "code" in err &&
          ((err as NodeJS.ErrnoException).code === "EBUSY" || (err as NodeJS.ErrnoException).code === "EPERM")
        ) {
          await new Promise((r) => setTimeout(r, 40));
          continue;
        }
        break;
      }
    }
  }
  return undefined;
}

export async function getJobLogs(jobId: string, maxLines = 100): Promise<string> {
  try {
    const workDir = await resolveWorkDir(jobId);
    const logPath = path.join(workDir, "clipper.log");
    return await readLogTail(logPath, maxLines);
  } catch {
    return "";
  }
}

function isAllowedLocalVideoPath(filePath: string): boolean {
  const resolved = path.resolve(filePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_VIDEO_EXTS.has(ext)) {
    return false;
  }
  const lower = resolved.toLowerCase();
  // Disallow critical OS system directories
  if (
    lower.startsWith("c:\\windows") ||
    lower.startsWith("c:\\program files") ||
    lower.startsWith("/etc") ||
    lower.startsWith("/sys") ||
    lower.startsWith("/proc") ||
    lower.startsWith("/root")
  ) {
    return false;
  }
  return true;
}


async function validateUploadedVideoPath(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  if (!ALLOWED_VIDEO_EXTS.has(path.extname(resolved).toLowerCase())) {
    throw new Error("Unsupported video file type.");
  }
  const rootDir = await resolveRootDir();
  const allowedRoot = path.resolve(rootDir, "workdir", "uploads");
  const relative = path.relative(allowedRoot, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Import videos through the upload control. Arbitrary server paths are not allowed.");
  }
  try {
    const realRoot = await fs.realpath(allowedRoot);
    if (realRoot !== allowedRoot) throw new Error("Upload directory must not be a symbolic link.");
    const realFile = await fs.realpath(resolved);
    const realRelative = path.relative(realRoot, realFile);
    if (!realRelative || realRelative.startsWith("..") || path.isAbsolute(realRelative)) {
      throw new Error("Video path escapes the managed upload directory.");
    }
    const stat = await fs.stat(realFile);
    if (!stat.isFile()) throw new Error("Video source is not a regular file.");
    return realFile;
  } catch (error) {
    if (error instanceof Error && /escapes|regular file/.test(error.message)) throw error;
    throw new Error("Uploaded video file could not be found.");
  }
}

async function resolveContainedOutputFile(outputDir: string, candidate: string, extension: string): Promise<string | null> {
  try {
    const expectedRoot = path.resolve(outputDir);
    const realRoot = await fs.realpath(expectedRoot);
    if (realRoot !== expectedRoot) return null;
    const resolvedCandidate = path.isAbsolute(candidate) ? candidate : path.resolve(expectedRoot, candidate);
    const realFile = await fs.realpath(resolvedCandidate);
    const relative = path.relative(realRoot, realFile);
    if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
    if (path.extname(realFile).toLowerCase() !== extension) return null;
    const stat = await fs.stat(realFile);
    return stat.isFile() ? realFile : null;
  } catch {
    return null;
  }
}


// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapManifestClips(manifest: any): Clip[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (manifest.clips || []).map((c: any) => {
    const titleVariants = normalizeTitleVariants(c.title_variants?.length ? c.title_variants : c.seo?.title_variants || []);
    const requestedSelection = c.selected_title_variant || c.seo?.selected_title_variant || "direct";
    const selectedTitleVariant = titleVariants.some((variant) => variant.id === requestedSelection)
      ? requestedSelection
      : titleVariants[0]?.id || requestedSelection;

    return {
      id: `clip-${c.rank}`,
      title: c.seo?.youtube?.title || c.title,
      hook: c.hook,
      reason: c.reason,
      score: c.score,
      scoreBreakdown: c.score_breakdown,
      soundtrack: c.soundtrack,
      start: c.start,
      end: c.end,
      text: c.hook || c.title,
      kept: true,
      file: c.file,
      coverImage: c.cover_image || c.cover_path || undefined,
      thumbnailOptions: Array.isArray(c.thumbnail_options) ? c.thumbnail_options : undefined,
      selectedThumbnailOption: c.selected_thumbnail_option || undefined,
      captionStyle: c.caption_style ?? null,
      encoder: c.encoder ?? undefined,
      hookOverlay: c.hook_overlay,
      progressBar: c.progress_bar,
      loudnorm: c.loudnorm,
      template: c.template ?? "none",
      templateDisplayName: c.template_display_name ?? "Your Name",
      templateHandle: c.template_handle ?? "@yourhandle",
      titleVariants,
      selectedTitleVariant,
      seo: c.seo,
      dualFocusSettings: c.dual_focus_settings,
      publish: c.publish || {},
      schedule: c.schedule,
      analytics: c.analytics,
    };
  });
}

async function spawnClipperProcess(job: Job): Promise<void> {
  let logFd: number | null = null;
  const closeLog = () => {
    if (logFd === null) return;
    try {
      closeSync(logFd);
    } catch {
      // The child error and close events can both run.
    } finally {
      logFd = null;
    }
  };

  try {
    const rootDir = await resolveRootDir();
    const workDir = await resolveWorkDir(job.id);
    const outDir = await resolveOutDir(job.id);
    await fs.mkdir(workDir, { recursive: true });
    await fs.mkdir(outDir, { recursive: true });

    const logFile = path.join(workDir, "clipper.log");
    logFd = openSync(logFile, "w");
    const childLogFd = logFd;

    const args = [
      "-m",
      "clipper.cli",
      "run",
      job.source,
      "-n",
      String(job.clipCount),
      "-p",
      job.provider,
      "--workdir",
      workDir,
      "--outdir",
      outDir,
      "--layout",
      job.layout || "fill",
    ];

    if (!job.vertical) args.push("--no-vertical");
    if (job.trimSilence) args.push("--trim-silence");
    appendCommonRenderArgs(args, job);

    let spawnFailed = false;
    const child = spawn(/*turbopackIgnore: true*/ PYTHON, args, {
      cwd: rootDir,
      stdio: ["ignore", childLogFd, childLogFd],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
    });

    child.on("error", async (error) => {
      spawnFailed = true;
      closeLog();
      console.error("[clipper] Failed to start child process:", error);
      await storeMutex.runExclusive(async () => {
        const currentJobs = await readJobs();
        const idx = currentJobs.findIndex((j) => j.id === job.id);
        if (idx === -1 || currentJobs[idx].status === "done") return;
        currentJobs[idx].status = "error";
        currentJobs[idx].error = `Could not start clipper process: ${error.message}`;
        await writeJobs(currentJobs);
      });
    });

    child.on("close", async (code) => {
      closeLog();
      if (spawnFailed) return;

      await storeMutex.runExclusive(async () => {
        // Check if manifest was produced on disk first (even if process had non-zero exit code)
        let manifest: Record<string, unknown> | null = null;
        try {
          const raw = await fs.readFile(path.join(outDir, "metadata.json"), "utf8");
          manifest = JSON.parse(raw);
        } catch {
          manifest = null;
        }

        const currentJobs = await readJobs();
        const idx = currentJobs.findIndex((j) => j.id === job.id);
        if (idx === -1) return;

        if (manifest && Array.isArray(manifest.clips) && manifest.clips.length > 0) {
          currentJobs[idx].status = "done";
          currentJobs[idx].clips = mapManifestClips(manifest);
          delete currentJobs[idx].error;
          await writeJobs(currentJobs);
          return;
        }

        if (code === 0) {
          if (manifest) {
            currentJobs[idx].status = "done";
            currentJobs[idx].clips = mapManifestClips(manifest);
            await writeJobs(currentJobs);
          }
        } else {
          let errSnippet = "";
          try {
            const logContent = await fs.readFile(logFile, "utf8");
            const lines = logContent.trim().split("\n");
            errSnippet = lines.slice(-4).join(" ").trim();
          } catch {
            // unable to read log
          }

          if (currentJobs[idx].status !== "done") {
            currentJobs[idx].status = "error";
            currentJobs[idx].error = errSnippet || `Process failed with exit code ${code}`;
            await writeJobs(currentJobs);
          }
        }
      });
    });

    child.unref();

    const metaFile = path.join(outDir, "metadata.json");
    let attempts = 0;

    const interval = setInterval(async () => {
      attempts += 1;
      if (attempts > 300) {
        clearInterval(interval);
        return;
      }

      try {
        const raw = await fs.readFile(metaFile, "utf8");
        const manifest = JSON.parse(raw);
        clearInterval(interval);

        await storeMutex.runExclusive(async () => {
          const currentJobs = await readJobs();
          const idx = currentJobs.findIndex((j) => j.id === job.id);
          if (idx !== -1 && currentJobs[idx].status !== "done") {
            currentJobs[idx].status = "done";
            currentJobs[idx].clips = mapManifestClips(manifest);
            delete currentJobs[idx].error;
            await writeJobs(currentJobs);
          }
        });
      } catch {
        // Output not written yet
      }
    }, 1500);
    interval.unref();
  } catch (error) {
    closeLog();
    const message = error instanceof Error ? error.message : "Unknown process startup error.";
    console.error("[clipper] Could not prepare clipper process:", error);
    await storeMutex.runExclusive(async () => {
      const currentJobs = await readJobs();
      const index = currentJobs.findIndex((item) => item.id === job.id);
      if (index === -1 || currentJobs[index].status === "done") return;
      currentJobs[index].status = "error";
      currentJobs[index].error = `Could not start clipper process: ${message}`;
      await writeJobs(currentJobs);
    }).catch((storeError) => {
      console.error("[clipper] Could not persist process startup failure:", storeError);
    });
  }
}

export async function listJobs(): Promise<JobView[]> {
  const jobs = await readJobs();

  // Jobs are independent. Resolve disk metadata and progress concurrently instead
  // of serially waiting on every file for every library refresh.
  const results = await Promise.all(
    jobs.map(async (job) => {
      let recoveredClips: Clip[] | undefined;

      // Self-heal: Recover completed clips when the job record is incomplete.
      if (job.status !== "done" || !job.clips || job.clips.length === 0) {
        try {
          const outDir = await resolveOutDir(job.id);
          const raw = await fs.readFile(path.join(outDir, "metadata.json"), "utf8");
          const manifest = JSON.parse(raw);
          if (manifest && Array.isArray(manifest.clips) && manifest.clips.length > 0) {
            recoveredClips = mapManifestClips(manifest);
            job.status = "done";
            job.clips = recoveredClips;
            delete job.error;
          }
        } catch {
          // No metadata.json on disk
        }
      }

      if (job.status === "running") {
        const progress = await readProgress(job.id);
        if (progress) job.progressInfo = progress;
      }

      return { jobId: job.id, view: hydrateJob(job), recoveredClips };
    }),
  );

  const recoveries = results.filter((result) => result.recoveredClips);
  if (recoveries.length > 0) {
    // Merge self-healing changes into the latest store snapshot while holding the
    // mutex. Writing the stale snapshot captured above could otherwise overwrite
    // a job created or updated during the filesystem reads.
    await storeMutex.runExclusive(async () => {
      const latestJobs = await readJobs();
      const recoveredById = new Map<string, Clip[]>();
      for (const result of recoveries) {
        if (result.recoveredClips) recoveredById.set(result.jobId, result.recoveredClips);
      }

      const mergedJobs = latestJobs.map((current) => {
        const clips = recoveredById.get(current.id);
        if (!clips || (current.status === "done" && current.clips?.length)) return current;

        const recovered: Job = { ...current, status: "done", clips };
        delete recovered.error;
        return recovered;
      });
      await writeJobs(mergedJobs);
    });
  }

  return results.map((result) => result.view).sort((a, b) => b.createdAt - a.createdAt);
}

/** Read only the small status fields used by progress and log polling. */
export async function getJobStatus(
  id: string,
): Promise<Pick<JobView, "id" | "status" | "stageIndex" | "stageId" | "progress" | "progressMessage" | "error"> | null> {
  const jobs = await readJobs();
  const job = jobs.find((item) => item.id === id);
  if (!job) return null;

  const progressInfo = job.status === "running"
    ? await readProgress(job.id)
    : job.progressInfo;
  const view = hydrateJob(progressInfo ? { ...job, progressInfo } : job);

  return {
    id: view.id,
    status: view.status,
    stageIndex: view.stageIndex,
    stageId: view.stageId,
    progress: view.progress,
    progressMessage: view.progressMessage,
    error: view.error,
  };
}

/** Return only one clip's changing publish state from the live manifest. */
export async function getClipPublishStatus(
  jobId: string,
  clipId: string,
): Promise<Pick<Clip, "publish" | "analytics"> | null> {
  const jobs = await readJobs();
  const job = jobs.find((item) => item.id === jobId);
  if (!job) return null;

  const rank = Number(clipId.replace(/^clip-/, ""));
  if (!Number.isInteger(rank) || rank < 1) return null;

  const storedClip = job.clips.find((clip) => clip.id === clipId);
  let manifestClip: { publish?: Clip["publish"]; analytics?: Clip["analytics"] } | undefined;

  try {
    const outDir = await resolveOutDir(jobId);
    const raw = await fs.readFile(path.join(outDir, "metadata.json"), "utf8");
    const manifest: unknown = JSON.parse(raw);
    if (
      manifest &&
      typeof manifest === "object" &&
      "clips" in manifest &&
      Array.isArray(manifest.clips)
    ) {
      const row = manifest.clips.find(
        (item: unknown) =>
          item &&
          typeof item === "object" &&
          "rank" in item &&
          Number(item.rank) === rank,
      );
      if (row && typeof row === "object") {
        manifestClip = row as { publish?: Clip["publish"]; analytics?: Clip["analytics"] };
      }
    }
  } catch (error) {
    if (
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      (error as NodeJS.ErrnoException).code !== "ENOENT"
    ) {
      throw error;
    }
  }

  if (!storedClip && !manifestClip) return null;
  return {
    publish: manifestClip?.publish ?? storedClip?.publish ?? {},
    analytics: manifestClip?.analytics ?? storedClip?.analytics,
  };
}

export async function getJob(id: string): Promise<JobView | null> {
  const jobs = await readJobs();
  const index = jobs.findIndex((job) => job.id === id);
  if (index === -1) return null;

  const job = jobs[index];

  // Self-heal & sync latest clip status (including live upload progress):
  try {
    const outDir = await resolveOutDir(job.id);
    const raw = await fs.readFile(path.join(outDir, "metadata.json"), "utf8");
    const manifest = JSON.parse(raw);
    if (manifest && Array.isArray(manifest.clips) && manifest.clips.length > 0) {
      const freshClips = mapManifestClips(manifest);
      job.clips = freshClips;
      if (job.status !== "done") {
        job.status = "done";
        delete job.error;
      }
    }
  } catch {
    // No metadata on disk
  }

  if (job.status === "running") {
    const p = await readProgress(job.id);
    if (p) job.progressInfo = p;
  }
  return hydrateJob(job);
}

export async function createJob(input: CreateJobInput): Promise<JobView> {
  let source = (input.sourceUrl || input.fileName || "").trim();
  if (!source) {
    throw new Error("Please specify a video URL or local file path.");
  }

  const isUrl = /^https?:\/\//i.test(source);
  if (!isUrl) source = await validateUploadedVideoPath(source);

  const clipCount = Math.min(10, Math.max(1, Math.round(input.clipCount) || 5));
  const opts = await normalizeRenderOptions(input, {
    defaultCaptions: false,
    defaultHookOverlay: true,
  });
  if (opts.template !== "none" && !input.vertical) {
    throw new Error("Social media templates require Vertical 9:16 to be enabled.");
  }
  const now = Date.now();

  const job: Job = {
    id: `job-${now.toString(36)}-${Math.floor(Math.random() * 1000).toString(36)}`,
    source,
    sourceKind: isUrl ? "url" : "file",
    clipCount,
    provider: opts.provider,
    ...(opts.llmModel ? { llmModel: opts.llmModel } : {}),
    vertical: Boolean(input.vertical),
    captions: opts.captions,
    captionStyle: opts.captionStyle,
    layout: input.layout === "fit_blur" ? "fit_blur" : input.layout === "split_screen" ? "split_screen" : "fill",
    template: opts.template,
    templateDisplayName: opts.templateDisplayName,
    templateHandle: opts.templateHandle,
    videoEncoder: opts.videoEncoder,
    trimSilence: opts.trimSilence,
    hookOverlay: opts.hookOverlay,
    progressBar: opts.progressBar,
    loudnorm: opts.loudnorm,
    soundtrackPath: opts.soundtrackPath,
    soundtrackVolume: opts.soundtrackVolume,
    soundtrackMode: opts.soundtrackMode,
    soundtrackStart: opts.soundtrackStart,
    soundtrackEnd: opts.soundtrackEnd,
    soundtrackOverflow: opts.soundtrackOverflow,
    createdAt: now,
    startedAt: now,
    status: "running",
    clips: [],
    progressInfo: {
      stage: "ingest",
      percent: 4,
      message: "Queuing clipper process...",
    },
  };

  return storeMutex.runExclusive(async () => {
    const jobs = await readJobs();
    jobs.push(job);
    await writeJobs(jobs);

    // Trigger real pipeline runner in background
    void spawnClipperProcess(job);

    return hydrateJob(job);
  });
}

export async function deleteJob(id: string): Promise<boolean> {
  return runForJob(id, async () => {
  const deletedResult = await storeMutex.runExclusive(async () => {
    const jobs = await readJobs();
    const index = jobs.findIndex((job) => job.id === id);
    if (index === -1) return null;
    const [job] = jobs.splice(index, 1);
    const sourceStillInUse =
      job.sourceKind === "file" &&
      jobs.some((other) => other.sourceKind === "file" && other.source === job.source);
    await writeJobs(jobs);
    return { job, sourceStillInUse };
  });
  if (!deletedResult) return false;
  const { job: deletedJob, sourceStillInUse } = deletedResult;

  const workDir = await resolveWorkDir(id);
  const outDir = await resolveOutDir(id);
  const progressFile = path.join(DATA_DIR, `progress-${id}.json`);
  const cleanup: Promise<unknown>[] = [
    fs.rm(workDir, { recursive: true, force: true }),
    fs.rm(outDir, { recursive: true, force: true }),
    fs.unlink(progressFile),
  ];
  if (deletedJob.sourceKind === "file" && !sourceStillInUse) {
    cleanup.push(
      validateUploadedVideoPath(deletedJob.source)
        .then((safePath) => fs.unlink(safePath))
        .catch(() => undefined),
    );
  }
  // Slow disk cleanup is intentionally outside the global JSON-store mutex.
  await Promise.allSettled(cleanup);
  return true;
  });
}
export async function setJobClips(jobId: string, clips: Clip[]): Promise<JobView> {
  return storeMutex.runExclusive(async () => {
    const jobs = await readJobs();
    const index = jobs.findIndex((j) => j.id === jobId);
    if (index === -1) throw new Error("Job not found.");
    jobs[index].clips = clips;
    jobs[index].status = "done";
    await writeJobs(jobs);
    return hydrateJob(jobs[index]);
  });
}

export async function patchClip(
  jobId: string,
  clipId: string,
  patch: Partial<Pick<Clip, "kept" | "start" | "end">> & { title?: string; description?: string; caption?: string; hashtags?: string[] },
): Promise<JobView> {
  return storeMutex.runExclusive(async () => {
    const jobs = await readJobs();
    const index = jobs.findIndex((job) => job.id === jobId);
    if (index === -1) {
      throw new Error("Job not found.");
    }

    const job = jobs[index];
    const target = job.clips.find((c) => c.id === clipId);
    if (!target) {
      throw new Error(`Clip ${clipId} not found.`);
    }

    if (patch.title !== undefined && patch.title.length > 100) throw new Error("Title must be 100 characters or fewer.");
    if (patch.description !== undefined && patch.description.length > 5000) throw new Error("Description must be 5,000 characters or fewer.");
    if (patch.caption !== undefined && patch.caption.length > 2200) throw new Error("Caption must be 2,200 characters or fewer.");
    if (patch.hashtags !== undefined && (patch.hashtags.length > 30 || patch.hashtags.some((tag) => tag.length > 100))) {
      throw new Error("Use up to 30 hashtags, each 100 characters or fewer.");
    }

    const editingMetadata = patch.title !== undefined || patch.description !== undefined ||
      patch.caption !== undefined || patch.hashtags !== undefined;
    const baseSeo = target.seo || {
      youtube: { title: target.title, description: "", tags: [] },
      instagram: { caption: "" },
      hashtags: [],
      keywords: [],
    };
    const nextSeo = editingMetadata ? {
      ...baseSeo,
      youtube: {
        ...baseSeo.youtube,
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.description !== undefined ? { description: patch.description } : {}),
      },
      instagram: {
        ...baseSeo.instagram,
        ...(patch.caption !== undefined ? { caption: patch.caption } : {}),
      },
      ...(patch.hashtags !== undefined ? { hashtags: patch.hashtags } : {}),
    } : target.seo;
    const nextPatch = {
      ...target,
      ...(patch.kept !== undefined ? { kept: patch.kept } : {}),
      ...(patch.start !== undefined ? { start: patch.start } : {}),
      ...(patch.end !== undefined ? { end: patch.end } : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(nextSeo ? { seo: nextSeo } : {}),
    };
    if (nextPatch.end <= nextPatch.start) {
      throw new Error("End timestamp must be strictly greater than start timestamp.");
    }

    const clips = job.clips.map((clip) => clip.id === clipId ? nextPatch : clip);
    jobs[index] = { ...jobs[index], clips };

    // Keep exported metadata in sync for subsequent publish and schedule actions.
    if (editingMetadata) {
      try {
        const manifestPath = path.join(await resolveOutDir(jobId), "metadata.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      const rank = Number(clipId.replace("clip-", ""));
      const item = Array.isArray(manifest.clips)
        ? manifest.clips.find((entry: { rank?: number }) => Number(entry.rank) === rank)
        : undefined;
      if (item) {
        if (patch.title !== undefined) {
          item.title = patch.title;
          item.seo = item.seo || {};
          item.seo.youtube = item.seo.youtube || {};
          item.seo.youtube.title = patch.title;
        }
        if (patch.description !== undefined || patch.caption !== undefined || patch.hashtags !== undefined) {
          item.seo = item.seo || {};
          if (patch.description !== undefined) {
            item.seo.youtube = item.seo.youtube || {};
            item.seo.youtube.description = patch.description;
          }
          if (patch.caption !== undefined) {
            item.seo.instagram = item.seo.instagram || {};
            item.seo.instagram.caption = patch.caption;
          }
          if (patch.hashtags !== undefined) item.seo.hashtags = patch.hashtags;
        }
        await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
      }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }

    await writeJobs(jobs);
    return hydrateJob(jobs[index]);
  });
}

export async function rerenderClip(
  jobId: string,
  clipId: string,
  start: number,
  end: number,
  captionStyle?: string,
  template?: string,
  templateDisplayName?: string,
  templateHandle?: string,
): Promise<JobView> {
  return runForJob(jobId, async () => {
    const job = await storeMutex.runExclusive(async () => {
      const jobs = await readJobs();
      return jobs.find((item) => item.id === jobId) || null;
    });
    if (!job) throw new Error("Job not found.");
    const rank = Number(clipId.replace("clip-", ""));
    if (!/^clip-\d+$/.test(clipId) || !Number.isInteger(rank) || rank < 1) throw new Error("Invalid clip id.");
    const targetClip = job.clips.find((item) => item.id === clipId);
    if (job.mode === "dual_focus" || targetClip?.dualFocusSettings) {
      throw new Error("Dual Focus clips cannot be re-rendered with single-stream settings. Open the job in Dual Focus Crop instead.");
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      throw new Error("Clip end timestamp must be greater than its start timestamp.");
    }
    if (captionStyle && !ALLOWED_CAPTION_STYLES.has(captionStyle)) throw new Error("Choose a supported caption style.");
    if (template !== undefined && !ALLOWED_SOCIAL_TEMPLATES.has(template)) throw new Error("Choose a supported social template.");

    const rootDir = await resolveRootDir();
    const manifest = path.join(await resolveOutDir(jobId), "metadata.json");
    await fs.access(manifest).catch(() => { throw new Error("This job has no exported clips yet."); });
    const args = ["-m", "clipper.cli", "rerender", manifest, "--rank", String(rank), "--start", String(start), "--end", String(end)];
    if (captionStyle) args.push("--caption-style", captionStyle);
    if (template !== undefined) args.push("--template", template);
    if (templateDisplayName) args.push("--template-name", templateDisplayName.slice(0, 40));
    if (templateHandle) args.push("--template-handle", templateHandle.slice(0, 32));
    if (job.videoEncoder && job.videoEncoder !== "auto") args.push("--encoder", job.videoEncoder);

    const code = await new Promise<number>((resolve) => {
      const child = spawn(/*turbopackIgnore: true*/ PYTHON, args, { cwd: rootDir, stdio: "ignore", windowsHide: true });
      child.on("close", (value) => resolve(value ?? 1));
      child.on("error", () => resolve(1));
    });
    if (code !== 0) throw new Error(`Re-rendering clip failed with exit code ${code}`);
    const fresh = mapManifestClips(JSON.parse(await fs.readFile(manifest, "utf8")));
    return storeMutex.runExclusive(async () => {
      const current = await readJobs();
      const index = current.findIndex((item) => item.id === jobId);
      if (index === -1) throw new Error("Job not found.");
      current[index].clips = fresh;
      await writeJobs(current);
      return hydrateJob(current[index]);
    });
  });
}

export async function getClipVideoFile(jobId: string, clipId: string): Promise<string | null> {
  if (!/^clip-\d+$/.test(clipId)) return null;
  const jobs = await readJobs();
  const job = jobs.find((item) => item.id === jobId);
  if (!job) return null;
  const outputDir = await resolveOutDir(jobId);
  const clip = job.clips.find((item) => item.id === clipId);
  if (clip?.file) {
    const safeFile = await resolveContainedOutputFile(outputDir, clip.file, ".mp4");
    if (safeFile) return safeFile;
  }
  try {
    const rank = Number(clipId.slice("clip-".length));
    const files = await fs.readdir(/*turbopackIgnore: true*/ outputDir);
    const match = files.find((file) =>
      (file.startsWith(`${String(rank).padStart(2, "0")}_`) || file.startsWith(`${rank}_`)) &&
      file.toLowerCase().endsWith(".mp4"),
    );
    if (match) return await resolveContainedOutputFile(outputDir, match, ".mp4");
  } catch {
    // Output directory may not exist yet.
  }
  return null;
}

export async function getClipCoverFile(
  jobId: string,
  clipId: string,
  optionId?: string,
): Promise<string | null> {
  if (!/^clip-\d+$/.test(clipId)) return null;
  const jobs = await readJobs();
  const job = jobs.find((item) => item.id === jobId);
  if (!job) return null;
  const outputDir = await resolveOutDir(jobId);
  const clip = job.clips.find((item) => item.id === clipId);
  if (optionId && clip?.thumbnailOptions?.length) {
    const chosen = clip.thumbnailOptions.find((opt) => opt.id === optionId);
    if (chosen?.file) {
      const safeOption = await resolveContainedOutputFile(outputDir, chosen.file, ".jpg");
      if (safeOption) return safeOption;
    }
  }
  if (clip?.coverImage) {
    const safeCover = await resolveContainedOutputFile(outputDir, clip.coverImage, ".jpg");
    if (safeCover) return safeCover;
  }
  try {
    const rank = Number(clipId.slice("clip-".length));
    const files = await fs.readdir(/*turbopackIgnore: true*/ outputDir);
    if (optionId && /^option_[abc]$/.test(optionId)) {
      const suffix = `_thumb_${optionId.slice(-1)}.jpg`;
      const optMatch = files.find(
        (file) =>
          (file.startsWith(`${String(rank).padStart(2, "0")}_`) || file.startsWith(`${rank}_`)) &&
          file.toLowerCase().endsWith(suffix),
      );
      if (optMatch) return await resolveContainedOutputFile(outputDir, optMatch, ".jpg");
    }
    const match = files.find((file) =>
      (file.startsWith(`${String(rank).padStart(2, "0")}_`) || file.startsWith(`${rank}_`)) &&
      file.toLowerCase().endsWith("_cover.jpg"),
    );
    if (match) return await resolveContainedOutputFile(outputDir, match, ".jpg");
  } catch {
    // Output directory may not exist yet.
  }
  return null;
}

export async function resetYouTubeToken(): Promise<{ success: boolean; message: string }> {
  const rootDir = await resolveRootDir();
  const tokenFile = path.join(rootDir, "credentials", "youtube_token.json");
  try {
    await fs.unlink(tokenFile);
    return { success: true, message: "YouTube account disconnected. Click Publish to choose another channel." };
  } catch {
    return { success: true, message: "No active token file found." };
  }
}

export async function publishClip(
  jobId: string,
  clipId: string,
  platforms: Platform[],
  privacy?: "private" | "unlisted" | "public",
  reauth?: boolean,
): Promise<JobView> {
  return runForJob(jobId, async () => {
  const jobs = await readJobs();
  const index = jobs.findIndex((j) => j.id === jobId);
  if (index === -1) throw new Error("Job not found.");
  const rank = Number(clipId.replace("clip-", ""));
  if (!Number.isInteger(rank)) throw new Error("Invalid clip id.");
  const valid = platforms.filter((p): p is Platform => p === "youtube" || p === "instagram");
  if (!valid.length) throw new Error("Choose YouTube and/or Instagram.");

  const rootDir = await resolveRootDir();
  const outDir = await resolveOutDir(jobId);
  const manifest = path.join(outDir, "metadata.json");
  await fs.access(manifest).catch(() => {
    throw new Error("This job has no exported clips yet.");
  });

  const chosenPrivacy = privacy || "private";

  for (const platform of valid) {
    const publishArgs = [
      "-m",
      "clipper.cli",
      "publish",
      manifest,
      "--rank",
      String(rank),
      "--platform",
      platform,
    ];
    if (platform === "youtube") {
      publishArgs.push("--privacy", chosenPrivacy);
      if (reauth) {
        publishArgs.push("--reauth");
      }
    }

    let stderrOutput = "";
    const exitCode = await new Promise<number>((resolve) => {
      const child = spawn(
        /*turbopackIgnore: true*/ PYTHON,
        publishArgs,
        {
          cwd: rootDir,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: false,
          env: {
            ...process.env,
            PYTHONIOENCODING: "utf-8",
            PYTHONUTF8: "1",
          },
        },
      );
      child.stdout?.on("data", (chunk) => {
        const text = chunk.toString().trim();
        if (text) console.log(`[publish] ${text}`);
      });
      child.stderr?.on("data", (chunk) => {
        const text = chunk.toString();
        stderrOutput += text;
        console.error(`[publish error] ${text.trim()}`);
      });
      child.on("close", (code) => resolve(code ?? 0));
      child.on("error", (err) => {
        stderrOutput += err.message;
        resolve(1);
      });
    });

    if (exitCode !== 0) {
      console.warn(`[publish] Platform ${platform} exited with code ${exitCode}: ${stderrOutput}`);
    }
  }

  const raw = JSON.parse(await fs.readFile(manifest, "utf8"));
  const fresh = mapManifestClips(raw);

  return storeMutex.runExclusive(async () => {
    const current = await readJobs();
    const i = current.findIndex((j) => j.id === jobId);
    if (i !== -1) {
      current[i].clips = current[i].clips.map((c) => {
        const f = fresh.find((x) => x.id === c.id);
        return f ? { ...c, publish: f.publish, seo: f.seo ?? c.seo, schedule: f.schedule, analytics: f.analytics } : c;
      });
      await writeJobs(current);
      return hydrateJob(current[i]);
    }
    throw new Error("Job not found.");
  });
  });
}

/** Assign a scheduled post time to a clip. */
export async function scheduleClip(
  jobId: string,
  clipId: string,
  platform: Platform | "both",
  scheduledAtIso: string,
): Promise<JobView> {
  return runForJob(jobId, async () => {
    const exists = await storeMutex.runExclusive(async () => (await readJobs()).some((item) => item.id === jobId));
    if (!exists) throw new Error("Job not found.");
    const rank = Number(clipId.replace("clip-", ""));
    if (!/^clip-\d+$/.test(clipId) || !Number.isInteger(rank) || rank < 1) throw new Error("Invalid clip id.");
    if (!["youtube", "instagram", "both"].includes(platform)) throw new Error("Choose a supported publishing platform.");
    const scheduledAt = new Date(scheduledAtIso);
    if (!Number.isFinite(scheduledAt.getTime()) || scheduledAt.getTime() < Date.now() + 60_000) {
      throw new Error("Choose a valid publishing time at least one minute in the future.");
    }
    const rootDir = await resolveRootDir();
    const manifest = path.join(await resolveOutDir(jobId), "metadata.json");
    await fs.access(manifest).catch(() => { throw new Error("This job has no exported clips yet."); });
    const code = await new Promise<number>((resolve) => {
      const child = spawn(
        /*turbopackIgnore: true*/ PYTHON,
        ["-m", "clipper.cli", "schedule", manifest, "--rank", String(rank), "--time", scheduledAt.toISOString(), "--platform", platform],
        { cwd: rootDir, stdio: "ignore", windowsHide: true },
      );
      child.on("close", (value) => resolve(value ?? 1));
      child.on("error", () => resolve(1));
    });
    if (code !== 0) throw new Error(`Scheduling clip failed with code ${code}`);
    const fresh = mapManifestClips(JSON.parse(await fs.readFile(manifest, "utf8")));
    return storeMutex.runExclusive(async () => {
      const current = await readJobs();
      const index = current.findIndex((item) => item.id === jobId);
      if (index === -1) throw new Error("Job not found.");
      current[index].clips = fresh;
      await writeJobs(current);
      return hydrateJob(current[index]);
    });
  });
}

/** Fetch live performance analytics without blocking the global job store. */
export async function fetchClipAnalytics(jobId: string): Promise<JobView> {
  return runForJob(jobId, async () => {
    const exists = await storeMutex.runExclusive(async () => (await readJobs()).some((item) => item.id === jobId));
    if (!exists) throw new Error("Job not found.");
    const rootDir = await resolveRootDir();
    const manifest = path.join(await resolveOutDir(jobId), "metadata.json");
    await fs.access(manifest).catch(() => { throw new Error("Job manifest not found."); });
    const code = await new Promise<number>((resolve) => {
      const child = spawn(/*turbopackIgnore: true*/ PYTHON, ["-m", "clipper.cli", "analytics", manifest], {
        cwd: rootDir, stdio: "ignore", windowsHide: true,
      });
      child.on("close", (value) => resolve(value ?? 1));
      child.on("error", () => resolve(1));
    });
    if (code !== 0) throw new Error(`Analytics collection failed with exit code ${code}`);
    const fresh = mapManifestClips(JSON.parse(await fs.readFile(manifest, "utf8")));
    return storeMutex.runExclusive(async () => {
      const current = await readJobs();
      const index = current.findIndex((item) => item.id === jobId);
      if (index === -1) throw new Error("Job not found.");
      current[index].clips = fresh;
      await writeJobs(current);
      return hydrateJob(current[index]);
    });
  });
}

/** Switch the active title variant for a clip. */
export async function selectClipTitleVariant(
  jobId: string,
  clipId: string,
  variantId: string,
): Promise<JobView> {
  return storeMutex.runExclusive(async () => {
    const current = await readJobs();
    const i = current.findIndex((j) => j.id === jobId);
    if (i === -1) throw new Error("Job not found.");

    let updatedTitle: string | undefined;
    current[i].clips = current[i].clips.map((c) => {
      if (c.id !== clipId) return c;
      const variants = normalizeTitleVariants(c.titleVariants?.length ? c.titleVariants : c.seo?.title_variants || []);
      const targetVar = variants.find((v) => v.id === variantId);
      if (!targetVar) return c;
      updatedTitle = targetVar.title;
      return {
        ...c,
        title: targetVar.title,
        titleVariants: variants,
        selectedTitleVariant: variantId,
        seo: c.seo
          ? {
              ...c.seo,
              title_variants: variants,
              selected_title_variant: variantId,
              youtube: {
                ...c.seo.youtube,
                title: targetVar.title,
                title_variants: variants,
                selected_variant: variantId,
              },
            }
          : c.seo,
      };
    });

    if (updatedTitle !== undefined) {
      try {
        const manifestPath = path.join(await resolveOutDir(jobId), "metadata.json");
        const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
        const rank = Number(clipId.replace("clip-", ""));
        const item = Array.isArray(manifest.clips)
          ? manifest.clips.find((entry: { rank?: number }) => Number(entry.rank) === rank)
          : undefined;
        if (item) {
          item.title = updatedTitle;
          item.selected_title_variant = variantId;
          if (item.seo) {
            item.seo.selected_title_variant = variantId;
            if (item.seo.youtube) {
              item.seo.youtube.title = updatedTitle;
              item.seo.youtube.selected_variant = variantId;
            }
          }
          await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }

    await writeJobs(current);
    return hydrateJob(current[i]);
  });
}

/** Switch the active thumbnail option (A/B/C) for a clip and sync cover_image for publishing. */
export async function selectClipThumbnailOption(
  jobId: string,
  clipId: string,
  optionId: string,
): Promise<JobView> {
  return storeMutex.runExclusive(async () => {
    const current = await readJobs();
    const i = current.findIndex((j) => j.id === jobId);
    if (i === -1) throw new Error("Job not found.");

    const targetClip = current[i].clips.find((c) => c.id === clipId);
    if (!targetClip) throw new Error(`Clip ${clipId} not found.`);

    const options = targetClip.thumbnailOptions || [];
    const chosen = options.find((opt) => opt.id === optionId);
    if (!chosen) throw new Error(`Thumbnail option ${optionId} not found.`);

    const outputDir = await resolveOutDir(jobId);
    const safeChosenFile = await resolveContainedOutputFile(outputDir, chosen.file, ".jpg");
    if (!safeChosenFile) {
      throw new Error("Selected thumbnail file could not be found.");
    }

    const optionFileSet = new Set<string>();
    for (const opt of options) {
      const safeOpt = await resolveContainedOutputFile(outputDir, opt.file, ".jpg");
      if (safeOpt) optionFileSet.add(safeOpt);
    }

    let coverTargetPath: string | null = null;
    if (targetClip.coverImage) {
      const resolvedExisting = path.isAbsolute(targetClip.coverImage)
        ? targetClip.coverImage
        : path.resolve(outputDir, targetClip.coverImage);
      const rel = path.relative(outputDir, resolvedExisting);
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel) && resolvedExisting.toLowerCase().endsWith("_cover.jpg")) {
        const realExisting = await resolveContainedOutputFile(outputDir, resolvedExisting, ".jpg");
        if (realExisting && !optionFileSet.has(realExisting)) {
          coverTargetPath = realExisting;
        }
      }
    }
    if (!coverTargetPath) {
      const derivedCoverName = path.basename(safeChosenFile).replace(/_thumb_[abc]\.jpg$/i, "_cover.jpg");
      const candidateCover = path.join(outputDir, derivedCoverName);
      if (!optionFileSet.has(candidateCover) && candidateCover !== safeChosenFile) {
        coverTargetPath = candidateCover;
      }
    }

    let updatedCoverPath = safeChosenFile;
    if (coverTargetPath && !optionFileSet.has(coverTargetPath)) {
      if (coverTargetPath !== safeChosenFile) {
        await fs.copyFile(safeChosenFile, coverTargetPath);
      }
      updatedCoverPath = coverTargetPath;
    }

    current[i].clips = current[i].clips.map((c) =>
      c.id === clipId
        ? { ...c, selectedThumbnailOption: optionId, coverImage: updatedCoverPath }
        : c,
    );

    try {
      const manifestPath = path.join(outputDir, "metadata.json");
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      const rank = Number(clipId.replace("clip-", ""));
      const item = Array.isArray(manifest.clips)
        ? manifest.clips.find((entry: { rank?: number }) => Number(entry.rank) === rank)
        : undefined;
      if (item) {
        item.selected_thumbnail_option = optionId;
        item.cover_image = updatedCoverPath;
        await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }

    await writeJobs(current);
    return hydrateJob(current[i]);
  });
}

function sanitizeRenderErrorMessage(raw: string, fallback = "Dual Focus render failed."): string {
  const scrubbed = raw
    .replace(/[A-Za-z]:\\[^\s'"]+/g, "[file]")
    .replace(/\/(?:[^\s/'"]+\/)+[^\s'"]*/g, "[file]")
    .replace(/\s+/g, " ")
    .trim();
  if (!scrubbed) return fallback;
  return scrubbed.length > 260 ? `${scrubbed.slice(0, 257)}...` : scrubbed;
}

function isValidSafeId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

async function resolveContainedUploadFileByName(fileName: string): Promise<string> {
  const cleanName = fileName.trim();
  if (!cleanName || cleanName !== path.basename(cleanName) || cleanName.includes("..")) {
    throw new Error("Invalid video file reference.");
  }
  const rootDir = await resolveRootDir();
  const uploadsRoot = path.resolve(rootDir, "workdir", "uploads");
  return validateUploadedVideoPath(path.join(uploadsRoot, cleanName));
}

async function resolveJobSourceVideoFile(jobId: string): Promise<{ safePath: string; job: Job } | null> {
  if (!isValidSafeId(jobId)) return null;
  const jobs = await readJobs();
  const job = jobs.find((item) => item.id === jobId);
  if (!job) return null;

  if (job.sourceKind === "file") {
    try {
      const safeUpload = await validateUploadedVideoPath(job.source);
      return { safePath: safeUpload, job };
    } catch {
      // Fall through to check job workdir source.*
    }
  }

  const workDir = await resolveWorkDir(jobId);
  let realWorkDir: string;
  try {
    const resolvedWork = path.resolve(/*turbopackIgnore: true*/ workDir);
    realWorkDir = await fs.realpath(/*turbopackIgnore: true*/ resolvedWork);
    if (realWorkDir !== resolvedWork) return null;
  } catch {
    return null;
  }

  const dirsToScan: string[] = [realWorkDir];
  try {
    const entries = await fs.readdir(/*turbopackIgnore: true*/ realWorkDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name.startsWith("job_")) {
        dirsToScan.push(path.join(realWorkDir, entry.name));
      }
    }
  } catch {
    return null;
  }

  for (const dir of dirsToScan) {
    try {
      const files = await fs.readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true });
      const candidate = files.find(
        (entry) =>
          entry.isFile() &&
          entry.name.startsWith("source.") &&
          ALLOWED_VIDEO_EXTS.has(path.extname(entry.name).toLowerCase()),
      );
      if (candidate) {
        const realCandidate = await fs.realpath(path.join(dir, candidate.name));
        const rel = path.relative(realWorkDir, realCandidate);
        if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
          return { safePath: realCandidate, job };
        }
      }
    } catch {
      // try next dir
    }
  }
  return null;
}

export async function resolveDualFocusMediaFile(params: {
  sourceType?: "upload" | "job";
  fileName?: string;
  jobId?: string;
  videoId?: string;
}): Promise<{ safePath: string; label: string; sourceKind: "file" | "url"; job?: Job }> {
  if (params.videoId && !params.fileName && !params.jobId) {
    const asJob = await resolveJobSourceVideoFile(params.videoId);
    if (asJob) {
      return {
        safePath: asJob.safePath,
        label: path.basename(asJob.safePath),
        sourceKind: asJob.job.sourceKind,
        job: asJob.job,
      };
    }
    const safePath = await resolveContainedUploadFileByName(params.videoId);
    return {
      safePath,
      label: path.basename(safePath).replace(/^\d+_[0-9a-f-]+_/i, ""),
      sourceKind: "file",
    };
  }

  if (params.sourceType === "upload" || (params.fileName && params.sourceType !== "job")) {
    if (!params.fileName) throw new Error("Missing upload fileName.");
    const safePath = await resolveContainedUploadFileByName(params.fileName);
    return {
      safePath,
      label: path.basename(safePath).replace(/^\d+_[0-9a-f-]+_/i, ""),
      sourceKind: "file",
    };
  }

  if (params.sourceType === "job" || params.jobId) {
    if (!params.jobId) throw new Error("Missing jobId.");
    const found = await resolveJobSourceVideoFile(params.jobId);
    if (!found) {
      throw new Error("Source video for the selected job is unavailable on disk.");
    }
    return {
      safePath: found.safePath,
      label: path.basename(found.safePath),
      sourceKind: found.job.sourceKind,
      job: found.job,
    };
  }

  throw new Error("Specify an uploaded video or an existing job source.");
}

export async function listDualFocusSources(): Promise<DualFocusSourceOption[]> {
  const options: DualFocusSourceOption[] = [];
  const rootDir = await resolveRootDir();
  const uploadsDir = path.resolve(rootDir, "workdir", "uploads");

  try {
    const realUploads = await fs.realpath(uploadsDir);
    if (realUploads === uploadsDir) {
      const entries = await fs.readdir(/*turbopackIgnore: true*/ realUploads, { withFileTypes: true });
      const uploadStats = await Promise.all(
        entries
          .filter(
            (entry) =>
              entry.isFile() && ALLOWED_VIDEO_EXTS.has(path.extname(entry.name).toLowerCase()),
          )
          .map(async (entry) => {
            const stat = await fs.stat(path.join(realUploads, entry.name)).catch(() => null);
            return stat
              ? {
                  id: `upload:${entry.name}`,
                  kind: "upload" as const,
                  fileName: entry.name,
                  label: entry.name.replace(/^\d+_[0-9a-f-]+_/i, ""),
                  sizeBytes: stat.size,
                  updatedAt: Math.round(stat.mtimeMs),
                }
              : null;
          }),
      );
      for (const item of uploadStats) {
        if (item) options.push(item);
      }
    }
  } catch {
    // Uploads dir may not exist yet
  }

  const jobs = await readJobs();
  const jobCandidates = await Promise.all(
    jobs.slice(0, 40).map(async (job) => {
      const found = await resolveJobSourceVideoFile(job.id);
      if (!found) return null;
      const baseLabel =
        job.sourceKind === "file"
          ? path.basename(job.source).replace(/^\d+_[0-9a-f-]+_/i, "")
          : job.source;
      return {
        id: `job:${job.id}`,
        kind: "job" as const,
        jobId: job.id,
        label: `${baseLabel} (Job ${job.id.slice(-6)})`,
        updatedAt: job.createdAt,
        dualFocusSettings: job.dualFocusSettings,
      } satisfies DualFocusSourceOption;
    }),
  );

  for (const item of jobCandidates) {
    if (item) options.push(item);
  }

  return options.sort((a, b) => b.updatedAt - a.updatedAt);
}

async function probeDualFocusVideoDisplay(
  filePath: string,
): Promise<{ width: number; height: number; duration: number } | null> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,duration:stream_tags=rotate:stream_side_data=rotation:format=duration",
        "-of",
        "json",
        filePath,
      ],
      { timeout: 15_000 },
    );
    const parsed = JSON.parse(stdout || "{}") as {
      streams?: Array<{
        width?: number;
        height?: number;
        duration?: string | number;
        tags?: { rotate?: string | number };
        side_data_list?: Array<{ rotation?: string | number }>;
      }>;
      format?: { duration?: string | number };
    };
    const stream = parsed.streams?.[0];
    if (!stream || !stream.width || !stream.height || stream.width < 2 || stream.height < 2) {
      throw new Error("Source file does not contain a valid video stream.");
    }

    let rotation = 0;
    if (stream.tags?.rotate !== undefined) {
      const parsedRot = Number(stream.tags.rotate);
      if (Number.isFinite(parsedRot)) rotation = Math.round(parsedRot);
    }
    if (rotation === 0 && Array.isArray(stream.side_data_list)) {
      for (const sd of stream.side_data_list) {
        if (sd?.rotation !== undefined) {
          const parsedRot = Number(sd.rotation);
          if (Number.isFinite(parsedRot)) {
            rotation = Math.round(parsedRot);
            break;
          }
        }
      }
    }
    const rotMod = Math.abs(rotation) % 360;
    const width = rotMod === 90 || rotMod === 270 ? stream.height : stream.width;
    const height = rotMod === 90 || rotMod === 270 ? stream.width : stream.height;

    const rawDur = Number(parsed.format?.duration ?? stream.duration ?? 0);
    const duration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
    return { width, height, duration };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      return null;
    }
    if (error instanceof Error && /valid video stream/.test(error.message)) {
      throw error;
    }
    const stderr =
      error && typeof error === "object" && "stderr" in error
        ? String((error as { stderr?: unknown }).stderr || "")
        : "";
    if (/moov atom not found/i.test(stderr)) {
      throw new Error(
        "The uploaded video file appears incomplete or truncated (missing moov metadata). Please re-upload the video and try again.",
      );
    }
    throw new Error("Source video could not be inspected or appears corrupt.");
  }
}

async function spawnDualFocusProcess(
  job: Job,
  safeSourcePath: string,
  settingsSnapshot: DualFocusCropSettings,
): Promise<void> {
  let logFd: number | null = null;
  const closeLog = () => {
    if (logFd === null) return;
    try {
      closeSync(logFd);
    } catch {
      // Ignore close race
    } finally {
      logFd = null;
    }
  };

  try {
    const rootDir = await resolveRootDir();
    const workDir = await resolveWorkDir(job.id);
    const outDir = await resolveOutDir(job.id);
    await fs.mkdir(workDir, { recursive: true });
    await fs.mkdir(outDir, { recursive: true });

    const settingsFile = path.join(workDir, "dual_focus_settings.json");
    await fs.writeFile(settingsFile, JSON.stringify(settingsSnapshot, null, 2), "utf8");

    const logFile = path.join(workDir, "clipper.log");
    logFd = openSync(logFile, "w");
    const childLogFd = logFd;

    const args =
      job.renderMode === "ai_clips"
        ? [
            "-m",
            "clipper.cli",
            "run",
            safeSourcePath,
            "-n",
            String(job.clipCount),
            "-p",
            job.provider,
            "--workdir",
            workDir,
            "--outdir",
            outDir,
            "--layout",
            "dual_focus",
            "--dual-focus-settings",
            settingsFile,
            ...(job.trimSilence ? ["--trim-silence"] : []),
          ]
        : [
            "-m",
            "clipper.cli",
            "dual-focus",
            safeSourcePath,
            "--settings-file",
            settingsFile,
            "--job-id",
            job.id,
            "--workdir",
            workDir,
            "--outdir",
            outDir,
            "-p",
            job.provider,
          ];
    appendCommonRenderArgs(args, job);

    let spawnFailed = false;
    const child = spawn(/*turbopackIgnore: true*/ PYTHON, args, {
      cwd: rootDir,
      stdio: ["ignore", childLogFd, childLogFd],
      windowsHide: true,
      env: {
        ...process.env,
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
    });

    child.on("error", async (error) => {
      spawnFailed = true;
      closeLog();
      await storeMutex.runExclusive(async () => {
        const currentJobs = await readJobs();
        const idx = currentJobs.findIndex((j) => j.id === job.id);
        if (idx === -1 || currentJobs[idx].status === "done") return;
        currentJobs[idx].status = "error";
        currentJobs[idx].error = sanitizeRenderErrorMessage(
          `Could not start Dual Focus renderer: ${error.message}`,
        );
        await writeJobs(currentJobs);
      });
    });

    child.on("close", async (code) => {
      closeLog();
      if (spawnFailed) return;

      await storeMutex.runExclusive(async () => {
        let manifest: Record<string, unknown> | null = null;
        try {
          const raw = await fs.readFile(path.join(outDir, "metadata.json"), "utf8");
          manifest = JSON.parse(raw);
        } catch {
          manifest = null;
        }

        const currentJobs = await readJobs();
        const idx = currentJobs.findIndex((j) => j.id === job.id);
        if (idx === -1) return;

        if (manifest && Array.isArray(manifest.clips) && manifest.clips.length > 0) {
          currentJobs[idx].status = "done";
          currentJobs[idx].clips = mapManifestClips(manifest);
          delete currentJobs[idx].error;
          await writeJobs(currentJobs);
          return;
        }

        if (code !== 0 && currentJobs[idx].status !== "done") {
          let errSnippet = "";
          try {
            const logContent = await fs.readFile(logFile, "utf8");
            const lines = logContent.trim().split("\n");
            errSnippet = lines.slice(-3).join(" ").trim();
          } catch {
            // ignore
          }
          currentJobs[idx].status = "error";
          currentJobs[idx].error = sanitizeRenderErrorMessage(
            errSnippet || `Dual Focus render failed (exit code ${code}).`,
          );
          await writeJobs(currentJobs);
        }
      });
    });

    child.unref();

    const metaFile = path.join(outDir, "metadata.json");
    let attempts = 0;
    const interval = setInterval(async () => {
      attempts += 1;
      if (attempts > 300) {
        clearInterval(interval);
        return;
      }
      try {
        const raw = await fs.readFile(metaFile, "utf8");
        const manifest = JSON.parse(raw);
        clearInterval(interval);
        await storeMutex.runExclusive(async () => {
          const currentJobs = await readJobs();
          const idx = currentJobs.findIndex((j) => j.id === job.id);
          if (idx !== -1 && currentJobs[idx].status !== "done") {
            currentJobs[idx].status = "done";
            currentJobs[idx].clips = mapManifestClips(manifest);
            delete currentJobs[idx].error;
            await writeJobs(currentJobs);
          }
        });
      } catch {
        // Not written yet
      }
    }, 1500);
    interval.unref();
  } catch (error) {
    closeLog();
    const message = error instanceof Error ? error.message : "Failed to prepare Dual Focus render.";
    await storeMutex.runExclusive(async () => {
      const currentJobs = await readJobs();
      const idx = currentJobs.findIndex((j) => j.id === job.id);
      if (idx === -1 || currentJobs[idx].status === "done") return;
      currentJobs[idx].status = "error";
      currentJobs[idx].error = sanitizeRenderErrorMessage(message);
      await writeJobs(currentJobs);
    }).catch(() => undefined);
  }
}

export async function createDualFocusJob(
  input: CreateDualFocusJobInput & { videoId?: string },
): Promise<{ job: JobView; deduplicated: boolean }> {
  const resolvedSource = await resolveDualFocusMediaFile({
    sourceType: input.sourceType,
    fileName: input.fileName,
    jobId: input.jobId,
    videoId: input.videoId,
  });

  const probed = await probeDualFocusVideoDisplay(resolvedSource.safePath);
  const validation = validateDualFocusSettings(input.settings, probed ?? undefined);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const renderMode: DualFocusRenderMode = input.renderMode === "ai_clips" ? "ai_clips" : "single";
  const clipCount =
    renderMode === "ai_clips"
      ? Math.min(10, Math.max(1, Math.round(Number(input.clipCount) || 5)))
      : 1;

  const idempotencyKey =
    typeof input.idempotencyKey === "string" && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim().slice(0, 128)
      : undefined;

  const opts = await normalizeRenderOptions(input, {
    defaultCaptions: renderMode === "ai_clips",
    defaultHookOverlay: renderMode === "ai_clips",
    strictEnums: true,
    requireSoundtrackEndForManual: true,
  });
  const now = Date.now();

  const snapshotSettings: DualFocusCropSettings = {
    ...validation.value,
    ...(probed
      ? {
          source: {
            width: probed.width,
            height: probed.height,
            duration: probed.duration,
          },
        }
      : validation.value.source
        ? { source: { ...validation.value.source } }
        : {}),
  };

  const job: Job = {
    id: `job-${now.toString(36)}-${Math.floor(Math.random() * 1000).toString(36)}`,
    mode: "dual_focus",
    renderMode,
    ...(idempotencyKey ? { idempotencyKey } : {}),
    dualFocusSettings: snapshotSettings,
    source:
      resolvedSource.sourceKind === "file" &&
      path
        .resolve(resolvedSource.safePath)
        .startsWith(path.resolve(await resolveRootDir(), "workdir", "uploads"))
        ? resolvedSource.safePath
        : resolvedSource.job?.source || resolvedSource.label,
    sourceKind: resolvedSource.sourceKind,
    clipCount,
    provider: opts.provider,
    ...(opts.llmModel ? { llmModel: opts.llmModel } : {}),
    vertical: true,
    captions: opts.captions,
    captionStyle: opts.captionStyle,
    layout: "dual_focus",
    template: opts.template,
    templateDisplayName: opts.templateDisplayName,
    templateHandle: opts.templateHandle,
    videoEncoder: opts.videoEncoder,
    trimSilence: renderMode === "ai_clips" ? opts.trimSilence : false,
    hookOverlay: opts.hookOverlay,
    progressBar: opts.progressBar,
    loudnorm: opts.loudnorm,
    soundtrackPath: opts.soundtrackPath,
    soundtrackVolume: opts.soundtrackVolume,
    soundtrackMode: opts.soundtrackMode,
    soundtrackStart: opts.soundtrackStart,
    soundtrackEnd: opts.soundtrackEnd,
    soundtrackOverflow: opts.soundtrackOverflow,
    createdAt: now,
    startedAt: now,
    status: "running",
    clips: [],
    progressInfo: {
      stage: renderMode === "ai_clips" ? "ingest" : "reframe",
      percent: 6,
      message:
        renderMode === "ai_clips"
          ? `Queuing ${clipCount} AI Dual Focus 9:16 clip${clipCount === 1 ? "" : "s"}...`
          : "Queuing Dual Focus 9:16 render...",
    },
  };

  return storeMutex.runExclusive(async () => {
    const jobs = await readJobs();
    if (idempotencyKey) {
      const existing = jobs.find((item) => item.idempotencyKey === idempotencyKey);
      if (existing) {
        return { job: hydrateJob(existing), deduplicated: true };
      }
    }

    jobs.push(job);
    await writeJobs(jobs);

    void spawnDualFocusProcess(job, resolvedSource.safePath, snapshotSettings);

    return { job: hydrateJob(job), deduplicated: false };
  });
}

export async function saveJobDualFocusSettings(
  jobId: string,
  rawSettings: unknown,
): Promise<JobView> {
  const found = await resolveJobSourceVideoFile(jobId);
  const probed = found ? await probeDualFocusVideoDisplay(found.safePath) : null;
  const validation = validateDualFocusSettings(rawSettings, probed ?? undefined);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  return storeMutex.runExclusive(async () => {
    const jobs = await readJobs();
    const index = jobs.findIndex((item) => item.id === jobId);
    if (index === -1) throw new Error("Job not found.");
    jobs[index] = {
      ...jobs[index],
      dualFocusSettings: validation.value,
    };
    await writeJobs(jobs);
    return hydrateJob(jobs[index]);
  });
}



