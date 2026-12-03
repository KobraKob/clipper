import type { DualFocusCropSettings } from "./dualFocusSchema";
import type {
  Clip,
  CreateDualFocusJobInput,
  CreateJobInput,
  DualFocusSourceOption,
  JobView,
  Platform,
  Provider,
} from "./types";

async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body.error || res.statusText;
  } catch {
    return res.statusText;
  }
}

export async function uploadVideo(
  file: File,
): Promise<{ path: string; fileName: string; originalName: string; size: number }> {
  const res = await fetch("/api/upload", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function uploadSoundtrack(
  file: File,
): Promise<{ path: string; fileName: string; originalName: string; size: number }> {
  const res = await fetch("/api/upload/soundtrack", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(file.name),
    },
    body: file,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function createJob(input: CreateJobInput): Promise<JobView> {
  const res = await fetch("/api/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function fetchJob(id: string): Promise<JobView> {
  const res = await fetch(`/api/jobs/${id}`, { cache: "no-store" });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function fetchJobStatus(
  id: string,
): Promise<Pick<JobView, "id" | "status" | "stageIndex" | "stageId" | "progress" | "progressMessage" | "error">> {
  const res = await fetch(`/api/jobs/${id}/status`, { cache: "no-store" });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function fetchClipPublishStatus(
  jobId: string,
  clipId: string,
): Promise<Pick<Clip, "publish" | "analytics">> {
  const res = await fetch(
    `/api/jobs/${jobId}/clips/${clipId}/publish-status`,
    { cache: "no-store" },
  );
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}



export async function fetchJobs(): Promise<JobView[]> {
  const res = await fetch("/api/jobs", { cache: "no-store" });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function patchClip(
  jobId: string,
  clipId: string,
  patch: { kept?: boolean; start?: number; end?: number; title?: string; description?: string; caption?: string; hashtags?: string[] },
): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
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
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}/rerender`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ start, end, captionStyle, template, templateDisplayName, templateHandle }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export const PROVIDER_OPTIONS: { value: Provider; label: string }[] = [
  { value: "local", label: "Local" },
  { value: "groq", label: "Groq" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "gemini", label: "Gemini" },
];

export const GEMINI_MODEL_OPTIONS: { value: string; label: string; description: string }[] = [
  {
    value: "auto",
    label: "Auto (Flash + Pro)",
    description: "Gemini 2.5 Flash for screening and 2.5 Pro for ranking & SEO",
  },
  {
    value: "gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    description: "Fast, reliable JSON scoring and metadata",
  },
  {
    value: "gemini-2.5-flash-lite",
    label: "Gemini 2.5 Flash-Lite",
    description: "Ultra-low latency lightweight model",
  },
  {
    value: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    description: "Deep reasoning for complex hooks and SEO",
  },
  {
    value: "gemini-3-flash-preview",
    label: "Gemini 3 Flash (Preview)",
    description: "Next-gen fast preview model",
  },
  {
    value: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro (Preview)",
    description: "Next-gen pro preview model",
  },
  {
    value: "gemini-3.5-flash",
    label: "Gemini 3.5 Flash",
    description: "High-speed Gemini 3.5 Flash tier",
  },
  {
    value: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    description: "Latest Gemini 3.x Flash tier",
  },
  {
    value: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    description: "Gemini 4 generation model",
  },
  {
    value: "gemini-flash-latest",
    label: "Gemini Flash Latest",
    description: "Rolling latest Flash alias",
  },
  {
    value: "gemini-pro-latest",
    label: "Gemini Pro Latest",
    description: "Rolling latest Pro alias",
  },
];

export function formatProviderLabel(provider: Provider, llmModel?: string): string {
  const base = PROVIDER_OPTIONS.find((item) => item.value === provider)?.label ?? provider;
  if (provider === "gemini" && llmModel && llmModel !== "auto") {
    const modelLabel = GEMINI_MODEL_OPTIONS.find((item) => item.value === llmModel)?.label ?? llmModel;
    return `${base} (${modelLabel})`;
  }
  return base;
}

export function providerNote(provider: Provider): string {
  if (provider === "local") {
    return "Audio and scoring stay on this machine.";
  }
  if (provider === "openrouter") {
    return "LLM scoring powered by OpenRouter (NVIDIA Nemotron 3 Ultra 550B). Audio transcribed via Groq/Whisper.";
  }
  if (provider === "gemini") {
    return "LLM scoring powered by Google AI Studio (Gemini). Audio transcribed via Groq/Whisper.";
  }
  return "Audio and transcript text are sent to Groq (falls back to Gemini/OpenRouter when configured). Use local for private material.";
}

export async function publishClip(
  jobId: string,
  clipId: string,
  platforms: Platform[],
  privacy?: "private" | "unlisted" | "public",
  reauth?: boolean,
): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ platforms, privacy, reauth }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function resetYouTubeAuth(): Promise<{ success: boolean; message: string }> {
  const res = await fetch("/api/youtube/reset", { method: "POST" });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export type ScheduleProgressCallback = (progress: number, stage: string) => void;

export async function scheduleClip(
  jobId: string,
  clipId: string,
  platform: Platform | "both",
  scheduledAtIso: string,
  onProgress?: ScheduleProgressCallback,
): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}/schedule?stream=1`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/x-ndjson, application/json",
    },
    body: JSON.stringify({ platform, scheduledAtIso }),
  });

  if (!res.ok) throw new Error(await parseError(res));

  const contentType = res.headers.get("content-type") || "";
  if (contentType.includes("application/x-ndjson") && res.body) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalJob: JobView | null = null;
    let streamError: string | null = null;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const event = JSON.parse(trimmed) as {
              progress?: number;
              message?: string;
              job?: JobView;
              error?: string;
            };
            if (event.error) {
              streamError = event.error;
            }
            if (typeof event.progress === "number" && onProgress) {
              onProgress(event.progress, event.message || "");
            }
            if (event.job) {
              finalJob = event.job;
            }
          } catch {
            // Ignore non-JSON line
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    if (streamError) {
      throw new Error(streamError);
    }
    if (finalJob) {
      return finalJob;
    }
    throw new Error("Scheduling ended without returning job details.");
  }

  return res.json();
}

export async function fetchClipAnalytics(jobId: string, clipId: string): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}/analytics`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function selectTitleVariant(
  jobId: string,
  clipId: string,
  variantId: string,
): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}/title`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ variantId }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function selectThumbnailOption(
  jobId: string,
  clipId: string,
  optionId: string,
): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/clips/${clipId}/thumbnail`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ optionId }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function deleteJob(id: string): Promise<void> {
  const res = await fetch(`/api/jobs/${id}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function fetchJobLogs(id: string): Promise<{
  id: string;
  status: string;
  stageId: string;
  progress: number;
  progressMessage?: string;
  error?: string;
  logs: string;
}> {
  const res = await fetch(`/api/jobs/${id}/logs`, { cache: "no-store" });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function fetchDualFocusSources(): Promise<DualFocusSourceOption[]> {
  const res = await fetch("/api/dual-focus/sources", { cache: "no-store" });
  if (!res.ok) throw new Error(await parseError(res));
  const body = (await res.json()) as { sources?: DualFocusSourceOption[] };
  return body.sources ?? [];
}

export function dualFocusMediaUrl(source: { kind: "upload" | "job"; fileName?: string; jobId?: string }): string {
  const params = new URLSearchParams();
  params.set("sourceType", source.kind);
  if (source.kind === "upload" && source.fileName) params.set("fileName", source.fileName);
  if (source.kind === "job" && source.jobId) params.set("jobId", source.jobId);
  return `/api/dual-focus/media?${params.toString()}`;
}

export async function submitDualFocusRender(
  input: CreateDualFocusJobInput,
): Promise<JobView & { jobId?: string; deduplicated?: boolean }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (input.idempotencyKey) {
    headers["Idempotency-Key"] = input.idempotencyKey;
  }
  const res = await fetch("/api/dual-focus-crop", {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function saveJobDualFocusSettings(
  jobId: string,
  settings: DualFocusCropSettings,
): Promise<JobView> {
  const res = await fetch(`/api/jobs/${jobId}/dual-focus`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ settings }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}



