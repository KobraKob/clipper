import type { DualFocusCropSettings } from "@/lib/dualFocusSchema";
import type { JobView } from "@/lib/types";

export type JobStatusSnapshot = Pick<
  JobView,
  "id" | "status" | "stageIndex" | "stageId" | "progress" | "progressMessage" | "error"
>;

export function stripUploadPrefix(name: string): string {
  return name.replace(/^\d+_[0-9a-f-]+_/i, "");
}

export function formatJobSourceLabel(
  job: Pick<JobView, "id" | "source" | "sourceKind">,
): string {
  if (job.sourceKind === "file") {
    const base = job.source.split(/[\\/]/).pop() || job.id;
    return stripUploadPrefix(base) || base || job.id;
  }
  return job.source;
}

export function buildDualFocusSettingsPayload(
  validatedSettings: DualFocusCropSettings,
  sourceMeta?: { width: number; height: number; duration: number; metadataLoaded?: boolean },
): DualFocusCropSettings {
  if (
    !sourceMeta ||
    sourceMeta.metadataLoaded === false ||
    sourceMeta.width <= 0 ||
    sourceMeta.height <= 0
  ) {
    return validatedSettings;
  }
  return {
    ...validatedSettings,
    source: {
      width: sourceMeta.width,
      height: sourceMeta.height,
      duration: sourceMeta.duration,
    },
  };
}

export function mergeJobStatusSnapshot(
  prev: JobView | null,
  snap: JobStatusSnapshot,
): JobView | null {
  if (!prev) return prev;
  return {
    ...prev,
    status: snap.status,
    stageIndex: snap.stageIndex,
    stageId: snap.stageId,
    progress: snap.progress,
    progressMessage: snap.progressMessage,
    error: snap.error,
  };
}

/**
 * Poll a running Dual Focus job once. When status reaches a terminal state ("done" or "error"),
 * fetch the full job (including clips) BEFORE updating renderJob.status so React's effect cleanup
 * does not cancel and drop the full job update.
 */
export async function pollDualFocusJobStep(args: {
  jobId: string;
  fetchStatus: (id: string) => Promise<JobStatusSnapshot>;
  fetchFullJob: (id: string) => Promise<JobView>;
  isCancelled: () => boolean;
  onJobUpdate: (updater: (prev: JobView | null) => JobView | null) => void;
  onTerminal?: (job: JobView | null) => void;
}): Promise<void> {
  const snap = await args.fetchStatus(args.jobId);
  if (args.isCancelled()) return;

  if (snap.status === "done" || snap.status === "error") {
    try {
      const full = await args.fetchFullJob(args.jobId);
      if (args.isCancelled()) return;
      args.onJobUpdate(() => full);
      args.onTerminal?.(full);
    } catch {
      if (args.isCancelled()) return;
      args.onJobUpdate((prev) => mergeJobStatusSnapshot(prev, snap));
      args.onTerminal?.(null);
    }
    return;
  }

  args.onJobUpdate((prev) => mergeJobStatusSnapshot(prev, snap));
}

export async function saveDualFocusDraftStep(args: {
  jobId: string;
  validatedSettings: DualFocusCropSettings;
  sourceMeta?: { width: number; height: number; duration: number; metadataLoaded?: boolean };
  saveDraft: (jobId: string, settings: DualFocusCropSettings) => Promise<JobView>;
}): Promise<{ job: JobView; payload: DualFocusCropSettings }> {
  const payload = buildDualFocusSettingsPayload(args.validatedSettings, args.sourceMeta);
  const job = await args.saveDraft(args.jobId, payload);
  return { job, payload };
}
