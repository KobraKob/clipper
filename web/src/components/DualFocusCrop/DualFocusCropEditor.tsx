"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { FileInput } from "@astryxdesign/core/FileInput";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { Toolbar } from "@astryxdesign/core/Toolbar";
import { useToast } from "@astryxdesign/core/Toast";
import { CompositionControls } from "@/components/DualFocusCrop/CompositionControls";
import { CompositionPreview } from "@/components/DualFocusCrop/CompositionPreview";
import {
  CutOptionsPanel,
  DEFAULT_DUAL_FOCUS_CUT_OPTIONS,
  type DualFocusCutOptions,
} from "@/components/DualFocusCrop/CutOptionsPanel";
import { DualFocusTimelineControls } from "@/components/DualFocusCrop/DualFocusTimelineControls";
import { RegionSettingsPanel } from "@/components/DualFocusCrop/RegionSettingsPanel";
import { SourceVideoPreview } from "@/components/DualFocusCrop/SourceVideoPreview";
import {
  ArrowRightGlyph,
  FilmGlyph,
  PlayGlyph,
  RefreshGlyph,
  ScissorsGlyph,
} from "@/components/StudioIcons";
import { useCompositionPreview } from "@/hooks/useCompositionPreview";
import { useCropPointerInteraction } from "@/hooks/useCropPointerInteraction";
import { useDualFocusCropState } from "@/hooks/useDualFocusCropState";
import {
  dualFocusMediaUrl,
  fetchDualFocusSources,
  fetchJob,
  fetchJobStatus,
  saveJobDualFocusSettings,
  submitDualFocusRender,
  uploadSoundtrack,
  uploadVideo,
} from "@/lib/api";
import {
  buildDualFocusSettingsPayload,
  formatJobSourceLabel,
  pollDualFocusJobStep,
  saveDualFocusDraftStep,
  stripUploadPrefix,
} from "@/lib/dualFocusEditorHelpers";
import {
  DEFAULT_SOURCE_HEIGHT,
  DEFAULT_SOURCE_WIDTH,
  DUAL_FOCUS_ARRANGEMENT_PRESETS,
  type DualFocusCropSettings,
} from "@/lib/dualFocusSchema";
import { resizeCropRegion } from "@/lib/dualFocusGeometry";
import type { DualFocusSourceOption, JobView, VideoEncoder } from "@/lib/types";

const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024;
const VIDEO_EXT = /\.(mp4|mov|mkv|webm|m4v|avi|flv)$/i;

function serializeDraftSettings(s: DualFocusCropSettings): string {
  return JSON.stringify({
    regions: s.regions,
    composition: s.composition,
    output: s.output,
    trim: s.trim ?? null,
  });
}

type ActiveSource = {
  kind: "upload" | "job";
  fileName?: string;
  jobId?: string;
  label: string;
};

type ActiveSettingsPanel = "regions" | "layout" | "cut" | "audio";

type DualFocusCropEditorProps = {
  initialJobId?: string;
  initialFileName?: string;
};

export function DualFocusCropEditor({
  initialJobId,
  initialFileName,
}: DualFocusCropEditorProps) {
  const toast = useToast();

  const [sources, setSources] = useState<DualFocusSourceOption[]>([]);
  const [sourcesError, setSourcesError] = useState("");
  const [sourcePickerOpen, setSourcePickerOpen] = useState(!initialJobId && !initialFileName);
  const [activeSettingsPanel, setActiveSettingsPanel] = useState<ActiveSettingsPanel>("regions");
  const [activeSource, setActiveSource] = useState<ActiveSource | null>(() => {
    if (initialJobId) {
      return { kind: "job", jobId: initialJobId, label: `Job ${initialJobId.slice(-6)}` };
    }
    if (initialFileName) {
      return {
        kind: "upload",
        fileName: initialFileName,
        label: stripUploadPrefix(initialFileName) || initialFileName,
      };
    }
    return null;
  });

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localObjectUrl, setLocalObjectUrl] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const uploadSeqRef = useRef(0);

  const [sourceMeta, setSourceMeta] = useState({
    width: DEFAULT_SOURCE_WIDTH,
    height: DEFAULT_SOURCE_HEIGHT,
    duration: 0,
    metadataLoaded: false,
  });
  const [hasVideoFrame, setHasVideoFrame] = useState(false);
  const [videoLoadError, setVideoLoadError] = useState("");
  const [previewError, setPreviewError] = useState("");

  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(true);

  const [encoder, setEncoder] = useState<VideoEncoder>("auto");
  const [loudnorm, setLoudnorm] = useState(true);
  const [cutOptions, setCutOptions] = useState<DualFocusCutOptions>(DEFAULT_DUAL_FOCUS_CUT_OPTIONS);
  const [soundtrackFile, setSoundtrackFile] = useState<File | null>(null);
  const [soundtrackPath, setSoundtrackPath] = useState("");
  const [soundtrackName, setSoundtrackName] = useState("");
  const [soundtrackPreviewUrl, setSoundtrackPreviewUrl] = useState("");
  const [soundtrackDuration, setSoundtrackDuration] = useState(0);
  const [uploadingSoundtrack, setUploadingSoundtrack] = useState(false);
  const [soundtrackError, setSoundtrackError] = useState("");
  const soundtrackSeqRef = useRef(0);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftSaveError, setDraftSaveError] = useState("");
  const [lastSavedSettingsKey, setLastSavedSettingsKey] = useState<string | null>(null);
  const [renderError, setRenderError] = useState("");
  const [renderJob, setRenderJob] = useState<JobView | null>(null);
  const lastSubmissionRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayContainerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const {
    settings,
    settingsRef,
    selectedRegion,
    setSelectedRegion,
    minBounds,
    validation,
    canUndo,
    canRedo,
    undo,
    redo,
    beginGesture,
    updateTransientRegion,
    endGesture,
    updateRegionNumericField,
    nudgeRegion,
    setRegionLabel,
    resetRegion,
    resetAll,
    swapRegions,
    applyArrangementPreset,
    updateComposition,
    updateOutput,
    updateTrim,
    loadSettings,
  } = useDualFocusCropState({
    width: sourceMeta.width,
    height: sourceMeta.height,
    duration: sourceMeta.duration,
  });

  const sourceKind = activeSource?.kind;
  const sourceFileName = activeSource?.fileName;
  const sourceJobId = activeSource?.jobId;

  const videoSrc = useMemo(() => {
    if (localObjectUrl) return localObjectUrl;
    if (sourceKind) {
      return dualFocusMediaUrl({
        kind: sourceKind,
        fileName: sourceFileName,
        jobId: sourceJobId,
      });
    }
    return "";
  }, [localObjectUrl, sourceKind, sourceFileName, sourceJobId]);

  // Revoke object URLs on replacement/unmount to prevent browser memory leaks
  useEffect(() => {
    return () => {
      if (localObjectUrl) {
        URL.revokeObjectURL(localObjectUrl);
      }
    };
  }, [localObjectUrl]);

  useEffect(() => {
    return () => {
      if (soundtrackPreviewUrl) {
        URL.revokeObjectURL(soundtrackPreviewUrl);
      }
    };
  }, [soundtrackPreviewUrl]);

  const refreshSources = useCallback(async () => {
    try {
      const list = await fetchDualFocusSources();
      setSources(list);
      setSourcesError("");
    } catch (err) {
      setSourcesError(err instanceof Error ? err.message : "Could not load existing videos.");
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchDualFocusSources()
      .then((list) => {
        if (!cancelled) {
          setSources(list);
          setSourcesError("");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setSourcesError(err instanceof Error ? err.message : "Could not load existing videos.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Load saved Dual Focus settings if opened from an existing job
  useEffect(() => {
    if (!initialJobId) return;
    let cancelled = false;
    fetchJob(initialJobId)
      .then((job) => {
        if (cancelled) return;
        if (job.dualFocusSettings) {
          loadSettings(job.dualFocusSettings);
          setLastSavedSettingsKey(serializeDraftSettings(job.dualFocusSettings));
        } else {
          setLastSavedSettingsKey(null);
        }
        if (job.mode === "dual_focus") {
          setEncoder(job.videoEncoder || "auto");
          setLoudnorm(job.loudnorm !== false);
          setCutOptions((prev) => ({
            ...prev,
            renderMode: job.renderMode || "single",
            clipCount: job.clipCount || prev.clipCount,
            provider: job.provider || prev.provider,
            geminiModel: job.llmModel || "auto",
            captions: job.captions,
            captionStyle: job.captionStyle || prev.captionStyle,
            hookOverlay: job.hookOverlay ?? prev.hookOverlay,
            progressBar: job.progressBar ?? prev.progressBar,
            trimSilence: job.trimSilence ?? prev.trimSilence,
            template: job.template || "none",
            templateDisplayName: job.templateDisplayName || prev.templateDisplayName,
            templateHandle: job.templateHandle || prev.templateHandle,
          }));
        }
        setActiveSource({
          kind: "job",
          jobId: job.id,
          label: formatJobSourceLabel(job),
        });
      })
      .catch(() => {
        // Handled by media element error if source is missing
      });
    return () => {
      cancelled = true;
    };
  }, [initialJobId, loadSettings]);

  // Fingerprint current edit settings for rapid double-click idempotency
  const settingsFingerprint = useMemo(
    () =>
      JSON.stringify({
        source: activeSource ? { kind: activeSource.kind, fileName: activeSource.fileName, jobId: activeSource.jobId } : null,
        settings,
        cutOptions,
        soundtrackPath,
        encoder,
        loudnorm,
      }),
    [activeSource, settings, cutOptions, soundtrackPath, encoder, loudnorm],
  );

  // Undo / Redo keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo]);

  // Poll active render job status
  const isRenderRunning = renderJob?.status === "queued" || renderJob?.status === "running";
  const activeRenderJobId = renderJob?.id;
  useEffect(() => {
    if (!isRenderRunning || !activeRenderJobId) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      try {
        await pollDualFocusJobStep({
          jobId: activeRenderJobId,
          fetchStatus: fetchJobStatus,
          fetchFullJob: fetchJob,
          isCancelled: () => cancelled,
          onJobUpdate: setRenderJob,
          onTerminal: () => {
            lastSubmissionRef.current = null;
          },
        });
      } catch {
        // Polling retries automatically
      }
    }, 1800);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isRenderRunning, activeRenderJobId]);

  const {
    renderedBounds,
    activeDragKey,
    remeasureBounds,
    startDrag,
    handlePointerMove,
    finishDrag,
  } = useCropPointerInteraction({
    containerRef: overlayContainerRef,
    videoWidth: sourceMeta.width,
    videoHeight: sourceMeta.height,
    minWidth: minBounds.minWidth,
    minHeight: minBounds.minHeight,
    onSelectRegion: setSelectedRegion,
    onBeginGesture: beginGesture,
    onUpdateRegion: updateTransientRegion,
    onEndGesture: endGesture,
  });

  useCompositionPreview({
    videoRef,
    canvasRef,
    videoSrc,
    settings,
    settingsRef,
    sourceWidth: sourceMeta.width,
    sourceHeight: sourceMeta.height,
    hasVideoFrame,
    onRenderError: setPreviewError,
  });

  async function handleUploadFiles(files: File | File[] | null) {
    const file = Array.isArray(files) ? (files[0] ?? null) : files;
    if (!file) return;
    if (!file.type.startsWith("video/") && !VIDEO_EXT.test(file.name)) {
      setUploadError("Unsupported video type. Use MP4, MOV, MKV, WebM, M4V, AVI, or FLV.");
      return;
    }

    const uploadSeq = ++uploadSeqRef.current;
    setUploadError("");
    setVideoLoadError("");
    setPreviewError("");
    setDraftSaveError("");
    setLastSavedSettingsKey(null);
    setHasVideoFrame(false);
    setSourceMeta({
      width: DEFAULT_SOURCE_WIDTH,
      height: DEFAULT_SOURCE_HEIGHT,
      duration: 0,
      metadataLoaded: false,
    });
    setCurrentTime(0);
    setIsPlaying(false);
    setSelectedFile(file);
    setActiveSource(null);
    setRenderJob(null);
    setRenderError("");
    lastSubmissionRef.current = null;

    const previewUrl = URL.createObjectURL(file);
    setLocalObjectUrl(previewUrl);
    setUploading(true);

    try {
      const uploaded = await uploadVideo(file);
      if (uploadSeqRef.current !== uploadSeq) return;
      setActiveSource({
        kind: "upload",
        fileName: uploaded.fileName,
        label: uploaded.originalName,
      });
      setSourcePickerOpen(false);
      toast({ body: `Uploaded ${uploaded.originalName}`, uniqueID: "df-upload" });
      void refreshSources();
    } catch (err) {
      if (uploadSeqRef.current !== uploadSeq) return;
      setUploadError(err instanceof Error ? err.message : "Upload failed. Try again.");
    } finally {
      if (uploadSeqRef.current === uploadSeq) {
        setUploading(false);
      }
    }
  }

  function handleSelectExistingSource(sourceId: string) {
    const match = sources.find((item) => item.id === sourceId);
    if (!match) return;
    uploadSeqRef.current += 1;
    setUploading(false);
    setSelectedFile(null);
    setLocalObjectUrl("");
    setUploadError("");
    setVideoLoadError("");
    setPreviewError("");
    setDraftSaveError("");
    setRenderJob(null);
    setRenderError("");
    lastSubmissionRef.current = null;
    setHasVideoFrame(false);
    setSourceMeta({
      width: DEFAULT_SOURCE_WIDTH,
      height: DEFAULT_SOURCE_HEIGHT,
      duration: 0,
      metadataLoaded: false,
    });
    setCurrentTime(0);
    setIsPlaying(false);
    setActiveSource({
      kind: match.kind,
      fileName: match.fileName,
      jobId: match.jobId,
      label: match.label,
    });
    setSourcePickerOpen(false);
    if (match.dualFocusSettings) {
      loadSettings(match.dualFocusSettings);
      setLastSavedSettingsKey(serializeDraftSettings(match.dualFocusSettings));
    } else {
      setLastSavedSettingsKey(null);
    }
  }

  function handleLoadedMetadata() {
    const video = videoRef.current;
    if (!video) return;
    video.muted = isMuted;
    const w = video.videoWidth || DEFAULT_SOURCE_WIDTH;
    const h = video.videoHeight || DEFAULT_SOURCE_HEIGHT;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    setSourceMeta({ width: w, height: h, duration: dur, metadataLoaded: true });
    setVideoLoadError("");
    if (video.readyState >= 2) {
      setHasVideoFrame(true);
    }
    remeasureBounds();
  }

  function handleFrameReady() {
    setHasVideoFrame(true);
    remeasureBounds();
  }

  function handleTogglePlay() {
    const video = videoRef.current;
    if (!video || !videoSrc) return;
    if (video.paused || video.ended) {
      void video.play().catch(() => {
        setIsPlaying(false);
      });
    } else {
      video.pause();
    }
  }

  function handleSeek(nextTime: number) {
    const video = videoRef.current;
    if (!video) return;
    const maxD = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : sourceMeta.duration;
    const clamped = Math.max(0, Math.min(maxD || 0, nextTime));
    video.currentTime = clamped;
    setCurrentTime(clamped);
  }

  function handleStep(delta: number) {
    const video = videoRef.current;
    const cur = video ? video.currentTime : currentTime;
    handleSeek(cur + delta);
  }

  function handleToggleMute() {
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  }

  function handleKeyboardResize(
    key: "a" | "b",
    handle: "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se",
    arrowKey: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
    shiftKey: boolean,
  ) {
    const step = shiftKey ? 0.03 : 0.005;
    const dx = arrowKey === "ArrowLeft" ? -step : arrowKey === "ArrowRight" ? step : 0;
    const dy = arrowKey === "ArrowUp" ? -step : arrowKey === "ArrowDown" ? step : 0;
    beginGesture();
    const updated = resizeCropRegion(
      settings.regions[key],
      handle,
      dx,
      dy,
      minBounds.minWidth,
      minBounds.minHeight,
    );
    updateTransientRegion(key, updated);
    endGesture();
  }

  async function handleSaveDraft() {
    if (activeSource?.kind !== "job" || !activeSource.jobId) return;
    if (!validation.ok) {
      setDraftSaveError(validation.error);
      return;
    }

    const targetJobId = activeSource.jobId;
    setDraftSaveError("");
    setSavingDraft(true);
    try {
      const { job, payload } = await saveDualFocusDraftStep({
        jobId: targetJobId,
        validatedSettings: validation.value,
        sourceMeta: {
          width: sourceMeta.width,
          height: sourceMeta.height,
          duration: sourceMeta.duration,
          metadataLoaded: sourceMeta.metadataLoaded,
        },
        saveDraft: saveJobDualFocusSettings,
      });
      const savedSettings = job.dualFocusSettings ?? payload;
      setLastSavedSettingsKey(serializeDraftSettings(savedSettings));
      setSources((prev) =>
        prev.map((item) =>
          item.kind === "job" && item.jobId === targetJobId
            ? { ...item, dualFocusSettings: savedSettings }
            : item,
        ),
      );
      toast({ body: "Dual Focus draft saved to job.", uniqueID: "df-save-draft" });
    } catch (err) {
      setDraftSaveError(err instanceof Error ? err.message : "Could not save draft settings.");
    } finally {
      setSavingDraft(false);
    }
  }

  function updateCutOptions(patch: Partial<DualFocusCutOptions>) {
    setCutOptions((prev) => ({ ...prev, ...patch }));
  }

  async function handleSoundtrackFiles(files: File | File[] | null) {
    const file = Array.isArray(files) ? (files[0] ?? null) : files;
    if (!file) {
      handleClearSoundtrack();
      return;
    }

    const seq = ++soundtrackSeqRef.current;
    setSoundtrackError("");
    setSoundtrackFile(file);
    setSoundtrackPath("");
    setSoundtrackName("");
    setSoundtrackDuration(0);
    setSoundtrackPreviewUrl(URL.createObjectURL(file));
    setUploadingSoundtrack(true);

    try {
      const uploaded = await uploadSoundtrack(file);
      if (soundtrackSeqRef.current !== seq) return;
      setSoundtrackPath(uploaded.path);
      setSoundtrackName(uploaded.originalName);
      toast({ body: `Uploaded soundtrack ${uploaded.originalName}`, uniqueID: "df-soundtrack" });
    } catch (err) {
      if (soundtrackSeqRef.current !== seq) return;
      setSoundtrackError(err instanceof Error ? err.message : "Could not upload soundtrack.");
      setSoundtrackFile(null);
      setSoundtrackPreviewUrl("");
    } finally {
      if (soundtrackSeqRef.current === seq) {
        setUploadingSoundtrack(false);
      }
    }
  }

  function handleSoundtrackMetadata(dur: number) {
    if (dur <= 0) return;
    setSoundtrackDuration(dur);
    setCutOptions((prev) => ({
      ...prev,
      soundtrackEnd: prev.soundtrackEnd > 0 ? Math.min(prev.soundtrackEnd, dur) : Number(dur.toFixed(1)),
    }));
  }

  function handleClearSoundtrack() {
    soundtrackSeqRef.current += 1;
    setUploadingSoundtrack(false);
    setSoundtrackFile(null);
    setSoundtrackPath("");
    setSoundtrackName("");
    setSoundtrackPreviewUrl("");
    setSoundtrackDuration(0);
    setSoundtrackError("");
  }

  async function handleStartRender() {
    if (!activeSource) {
      setRenderError("Upload a video or select an existing source before rendering.");
      return;
    }
    if (uploading) {
      setRenderError("Wait for the video upload to finish before starting the render.");
      return;
    }
    if (uploadingSoundtrack) {
      setRenderError("Wait for the background soundtrack upload to finish before starting the render.");
      return;
    }
    if (!validation.ok) {
      setRenderError(validation.error);
      return;
    }

    const manualEnd = cutOptions.soundtrackEnd || soundtrackDuration;
    if (soundtrackPath && cutOptions.soundtrackMode === "manual" && manualEnd <= cutOptions.soundtrackStart) {
      setRenderError("Manual soundtrack end time must be greater than its start time.");
      return;
    }

    setRenderError("");
    setSubmitting(true);
    try {
      const idempotencyKey =
        lastSubmissionRef.current && lastSubmissionRef.current.fingerprint === settingsFingerprint
          ? lastSubmissionRef.current.key
          : crypto.randomUUID();
      lastSubmissionRef.current = { fingerprint: settingsFingerprint, key: idempotencyKey };

      const payload = buildDualFocusSettingsPayload(validation.value, {
        width: sourceMeta.width,
        height: sourceMeta.height,
        duration: sourceMeta.duration,
        metadataLoaded: true,
      });
      if (cutOptions.renderMode === "ai_clips") {
        delete payload.trim;
      }

      const created = await submitDualFocusRender({
        sourceType: activeSource.kind,
        fileName: activeSource.fileName,
        jobId: activeSource.jobId,
        settings: payload,
        renderMode: cutOptions.renderMode,
        clipCount: cutOptions.renderMode === "ai_clips" ? cutOptions.clipCount : 1,
        provider: cutOptions.provider,
        llmModel:
          cutOptions.provider === "gemini" && cutOptions.geminiModel !== "auto"
            ? cutOptions.geminiModel
            : undefined,
        captions: cutOptions.captions,
        captionStyle: cutOptions.captionStyle,
        hookOverlay: cutOptions.hookOverlay,
        progressBar: cutOptions.progressBar,
        trimSilence: cutOptions.renderMode === "ai_clips" ? cutOptions.trimSilence : false,
        template: cutOptions.template,
        templateDisplayName: cutOptions.templateDisplayName,
        templateHandle: cutOptions.templateHandle,
        soundtrackPath: soundtrackPath || undefined,
        soundtrackVolume: cutOptions.soundtrackVolume,
        soundtrackMode: cutOptions.soundtrackMode,
        soundtrackStart: cutOptions.soundtrackStart,
        soundtrackEnd: manualEnd > 0 ? manualEnd : undefined,
        soundtrackOverflow: cutOptions.soundtrackOverflow,
        videoEncoder: encoder,
        loudnorm,
        idempotencyKey,
      });
      setRenderJob(created);
      if (created.status === "done" || created.status === "error") {
        lastSubmissionRef.current = null;
      }
      toast({
        body: created.deduplicated
          ? "Render job is already queued."
          : cutOptions.renderMode === "ai_clips"
            ? `AI clipping (${cutOptions.clipCount}) with Dual Focus started.`
            : "Dual Focus 9:16 render started.",
        uniqueID: "df-render-start",
      });
    } catch (err) {
      setRenderError(err instanceof Error ? err.message : "Could not start render.");
    } finally {
      setSubmitting(false);
    }
  }

  const isPortraitOrSquare =
    sourceMeta.metadataLoaded && sourceMeta.width > 0 && sourceMeta.width <= sourceMeta.height;
  const selectedExistingValue = activeSource
    ? `${activeSource.kind}:${activeSource.kind === "upload" ? activeSource.fileName : activeSource.jobId}`
    : "";
  const isDraftSaved =
    activeSource?.kind === "job" &&
    lastSavedSettingsKey !== null &&
    lastSavedSettingsKey === serializeDraftSettings(settings);

  return (
    <VStack gap={5}>
      {/* Editor Top Toolbar */}
      <Card padding={3} variant="default">
        <Toolbar
          label="Dual Focus Crop toolbar"
          size="sm"
          startContent={
            <HStack gap={2} align="center" wrap="wrap">
              <Icon icon={ScissorsGlyph} size="sm" color="accent" />
              <Text type="label" color="accent">
                DUAL FOCUS CROP
              </Text>
              {activeSource ? (
                <Text type="supporting" size="sm" color="secondary">
                  · {activeSource.label}
                </Text>
              ) : null}
            </HStack>
          }
          centerContent={
            <HStack gap={1.5} align="center" wrap="wrap">
              {DUAL_FOCUS_ARRANGEMENT_PRESETS.map((preset) => (
                <Button
                  key={preset.id}
                  label={preset.label}
                  variant="ghost"
                  size="sm"
                  onClick={() => applyArrangementPreset(preset.id)}
                />
              ))}
            </HStack>
          }
          endContent={
            <HStack gap={2} align="center" wrap="wrap">
              <Button
                label="Undo"
                variant="secondary"
                size="sm"
                isDisabled={!canUndo}
                onClick={undo}
              />
              <Button
                label="Redo"
                variant="secondary"
                size="sm"
                isDisabled={!canRedo}
                onClick={redo}
              />
              <Button
                label="Reset"
                variant="ghost"
                size="sm"
                icon={<Icon icon={RefreshGlyph} size="xsm" />}
                onClick={resetAll}
              />
              {activeSource?.kind === "job" && activeSource.jobId ? (
                <Button
                  label={savingDraft ? "Saving…" : isDraftSaved ? "Draft saved" : "Save draft"}
                  variant="secondary"
                  size="sm"
                  isLoading={savingDraft}
                  isDisabled={!validation.ok || savingDraft}
                  onClick={() => void handleSaveDraft()}
                />
              ) : null}
              <Button
                label={
                  submitting
                    ? "Starting…"
                    : uploading
                      ? "Uploading…"
                      : uploadingSoundtrack
                        ? "Uploading audio…"
                        : cutOptions.renderMode === "ai_clips"
                          ? `Cut ${cutOptions.clipCount} ${cutOptions.clipCount === 1 ? "clip" : "clips"}`
                          : "Render 9:16"
                }
                variant="primary"
                size="sm"
                icon={<Icon icon={PlayGlyph} size="xsm" />}
                isLoading={submitting || uploading || uploadingSoundtrack}
                isDisabled={!activeSource || !validation.ok}
                onClick={() => void handleStartRender()}
              />
            </HStack>
          }
        />
      </Card>

      {/* Compact source picker: stays collapsed after a source is selected */}
      <Card padding={3} variant="default">
        <VStack gap={sourcePickerOpen || !activeSource ? 3 : 0}>
          <HStack justify="between" align="center" wrap="wrap" gap={2}>
            <VStack gap={0.5}>
              <Text type="label" color="secondary">
                SOURCE VIDEO
              </Text>
              <Text type="supporting" size="sm" color="secondary">
                {activeSource?.label || selectedFile?.name || "Choose a video to begin editing"}
              </Text>
            </VStack>
            <Button
              label={sourcePickerOpen ? "Close source picker" : "Change source"}
              variant="secondary"
              size="sm"
              onClick={() => setSourcePickerOpen((open) => !open)}
            />
          </HStack>

          {sourcePickerOpen || !activeSource ? (
            <Grid columns={{ minWidth: 260, max: 2 }} gap={3} align="end">
              <FileInput
                label="Upload video"
                description="MP4, MOV, MKV, WebM, M4V, AVI, or FLV."
                mode="dropzone"
                accept="video/*,.mp4,.mov,.mkv,.webm,.m4v,.avi,.flv"
                maxSize={MAX_VIDEO_BYTES}
                value={selectedFile}
                onChange={(files) => void handleUploadFiles(files)}
                isLoading={uploading}
                placeholder="Drop source video here or browse"
                status={
                  uploadError
                    ? { type: "error", message: uploadError }
                    : uploading
                      ? { type: "warning", message: "Streaming upload to workspace…" }
                      : activeSource?.kind === "upload"
                        ? { type: "success", message: `Ready: ${activeSource.label}` }
                        : undefined
                }
                statusVariant="detached"
              />

              <VStack gap={2}>
                <Selector
                  label="Or open an existing workspace video"
                  description={
                    sources.length > 0
                      ? `${sources.length} workspace sources available`
                      : "Upload a video or run a Clipper job first"
                  }
                  value={selectedExistingValue}
                  onChange={handleSelectExistingSource}
                  isDisabled={sources.length === 0}
                  options={
                    sources.length > 0
                      ? sources.map((item) => ({ value: item.id, label: item.label }))
                      : [{ value: "", label: "No existing workspace videos found" }]
                  }
                  width="100%"
                />
                {sourcesError ? <Banner status="warning" title={sourcesError} /> : null}
              </VStack>
            </Grid>
          ) : null}
        </VStack>
      </Card>

      {isPortraitOrSquare ? (
        <Banner
          status="info"
          title="Portrait or square source detected"
          description="Two-region vertical compositions still work here, though smaller or narrower panels may crop or scale more aggressively."
        />
      ) : null}

      {!validation.ok ? (
        <Banner status="error" title="Invalid crop configuration" description={validation.error} />
      ) : null}

      {renderError ? (
        <Banner
          status="error"
          title="Render submission error"
          description={renderError}
          isDismissable
          onDismiss={() => setRenderError("")}
        />
      ) : null}

      {draftSaveError ? (
        <Banner
          status="error"
          title="Draft save error"
          description={draftSaveError}
          isDismissable
          onDismiss={() => setDraftSaveError("")}
        />
      ) : null}

      {/* Active / Completed Render Status */}
      {renderJob ? (
        <Card padding={4} variant="muted" elevation="low">
          <VStack gap={3}>
            <HStack justify="between" align="center" wrap="wrap" gap={2}>
              <HStack gap={2} align="center">
                <StatusDot
                  variant={
                    renderJob.status === "done"
                      ? "success"
                      : renderJob.status === "error"
                        ? "error"
                        : "warning"
                  }
                  isPulsing={isRenderRunning}
                  label={renderJob.status}
                />
                <Heading level={3}>
                  {renderJob.status === "done"
                    ? `9:16 Dual Focus Render Complete (${renderJob.clips.length} ${renderJob.clips.length === 1 ? "clip" : "clips"})`
                    : renderJob.status === "error"
                      ? "Dual Focus Render Failed"
                      : "Rendering 9:16 Composition…"}
                </Heading>
              </HStack>

              <HStack gap={2} wrap="wrap">
                <Button
                  label="Open in Job Studio"
                  href={`/jobs/${renderJob.id}`}
                  variant="primary"
                  size="sm"
                  endContent={<Icon icon={ArrowRightGlyph} size="xsm" />}
                />
                <Button label="Library" href="/library" variant="secondary" size="sm" />
              </HStack>
            </HStack>

            {isRenderRunning ? (
              <ProgressBar
                label={renderJob.progressMessage || "Compositing Dual Focus video…"}
                value={Math.max(4, Math.round(renderJob.progress * 100))}
                max={100}
                hasValueLabel
                variant="accent"
              />
            ) : null}

            {renderJob.status === "error" && renderJob.error ? (
              <Banner status="error" title="Render error" description={renderJob.error} />
            ) : null}

            {renderJob.status === "done" && renderJob.clips.length > 0 ? (
              <VStack gap={3}>
                <Grid columns={{ minWidth: 280, max: renderJob.clips.length > 1 ? 2 : 1 }} gap={3}>
                  {renderJob.clips.map((clip, index) => (
                    <Card key={clip.id} padding={3} variant="default">
                      <HStack gap={3} align="center" wrap="wrap">
                        <video
                          controls
                          playsInline
                          preload="metadata"
                          src={`/api/jobs/${renderJob.id}/clips/${clip.id}`}
                          className="aspect-[9/16] max-h-60 w-32 rounded-lg border border-[var(--color-border)] bg-[var(--color-background-body)] object-contain"
                        />
                        <VStack gap={1.5} className="min-w-0 flex-1">
                          <HStack gap={2} align="center" wrap="wrap">
                            <Badge label={`#${index + 1}`} variant="neutral" />
                            {typeof clip.score === "number" && clip.score > 0 ? (
                              <Badge label={`Score ${clip.score}/100`} variant="neutral" />
                            ) : null}
                            {clip.captionStyle ? (
                              <Badge label={clip.captionStyle} variant="neutral" />
                            ) : null}
                          </HStack>
                          <Text type="body" weight="semibold">
                            {clip.title}
                          </Text>
                          <Text type="supporting" color="secondary">
                            {clip.reason}
                          </Text>
                          <Text type="code" size="2xs" color="secondary" hasTabularNumbers>
                            {`${Math.max(0, clip.start).toFixed(1)}s – ${Math.max(0, clip.end).toFixed(1)}s`}
                          </Text>
                        </VStack>
                      </HStack>
                    </Card>
                  ))}
                </Grid>
                <Text type="code" size="2xs" color="secondary">
                  Snapshot locked at submission — open Job Studio to review SEO copy, titles, thumbnails, and publishing.
                </Text>
              </VStack>
            ) : null}
          </VStack>
        </Card>
      ) : null}

      {/* Focused editing workspace */}
      {videoSrc ? (
        <HStack gap={4} align="start" wrap="wrap">
          <VStack gap={3} className="min-w-0 flex-[1.55_1_520px]">
            <SourceVideoPreview
              videoRef={videoRef}
              containerRef={overlayContainerRef}
              videoSrc={videoSrc}
              regions={settings.regions}
              selectedRegion={selectedRegion}
              renderedBounds={renderedBounds}
              activeDragKey={activeDragKey}
              isLoadingMetadata={!sourceMeta.metadataLoaded && !videoLoadError}
              loadError={videoLoadError}
              onLoadedMetadata={handleLoadedMetadata}
              onFrameReady={handleFrameReady}
              onVideoError={() =>
                setVideoLoadError("Could not decode the selected video stream in this browser.")
              }
              onTimeUpdate={() => {
                if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
              }}
              onPlayStateChange={() => {
                if (videoRef.current) {
                  setIsPlaying(!videoRef.current.paused && !videoRef.current.ended);
                }
              }}
              onSelectRegion={setSelectedRegion}
              onMoveStart={(e, key) => startDrag(e, key, settings.regions[key], "move")}
              onResizeStart={(e, key, handle) =>
                startDrag(e, key, settings.regions[key], "resize", handle)
              }
              onPointerMove={handlePointerMove}
              onPointerEnd={finishDrag}
              onKeyboardNudge={nudgeRegion}
              onKeyboardResize={handleKeyboardResize}
            />

            <DualFocusTimelineControls
              currentTime={currentTime}
              duration={sourceMeta.duration}
              isPlaying={isPlaying}
              isMuted={isMuted}
              disabled={!sourceMeta.metadataLoaded}
              onTogglePlay={handleTogglePlay}
              onSeek={handleSeek}
              onStep={handleStep}
              onToggleMute={handleToggleMute}
            />

            <Card padding={3} variant="muted">
              <HStack justify="between" align="center" wrap="wrap" gap={2}>
                <HStack gap={2} align="center">
                  <Icon icon={FilmGlyph} size="xsm" color="secondary" />
                  <Text type="code" size="2xs" color="secondary" hasTabularNumbers>
                    {sourceMeta.width} × {sourceMeta.height}
                  </Text>
                </HStack>
                <Text type="supporting" size="2xs" color="secondary">
                  Drag to move · use handles to resize · select a region to edit its values
                </Text>
              </HStack>
            </Card>
          </VStack>

          <VStack
            gap={3}
            className="w-full min-w-0 flex-[1_1_360px] xl:sticky xl:top-4 xl:self-start"
          >
            <CompositionPreview
              canvasRef={canvasRef}
              settings={settings}
              hasVideoFrame={hasVideoFrame}
              previewError={previewError}
              maxPreviewWidth={180}
            />

            <Card padding={3} variant="default">
              <VStack gap={3}>
                <SegmentedControl
                  label="Editing controls"
                  value={activeSettingsPanel}
                  onChange={(value) => setActiveSettingsPanel(value as ActiveSettingsPanel)}
                  size="sm"
                  layout="fill"
                >
                  <SegmentedControlItem value="regions" label="Regions" />
                  <SegmentedControlItem value="layout" label="Layout" />
                  <SegmentedControlItem value="cut" label="Cut" />
                  <SegmentedControlItem value="audio" label="Audio" />
                </SegmentedControl>

                <VStack gap={3} className="xl:max-h-[min(46vh,30rem)] xl:overflow-y-auto xl:pr-1">
                  {activeSettingsPanel === "regions" ? (
                    <RegionSettingsPanel
                      regions={settings.regions}
                      selectedRegion={selectedRegion}
                      sourceWidth={sourceMeta.width}
                      sourceHeight={sourceMeta.height}
                      minWidth={minBounds.minWidth}
                      minHeight={minBounds.minHeight}
                      bare
                      onSelectRegion={setSelectedRegion}
                      onUpdateField={updateRegionNumericField}
                      onChangeLabel={setRegionLabel}
                      onResetRegion={resetRegion}
                    />
                  ) : null}

                  {activeSettingsPanel === "layout" ? (
                    <CompositionControls
                      settings={settings}
                      duration={sourceMeta.duration}
                      allowTrim={cutOptions.renderMode === "single"}
                      encoder={encoder}
                      loudnorm={loudnorm}
                      bare
                      section="all"
                      onChangeComposition={updateComposition}
                      onChangeOutput={updateOutput}
                      onChangeTrim={updateTrim}
                      onSwapRegions={swapRegions}
                      onChangeEncoder={setEncoder}
                      onChangeLoudnorm={setLoudnorm}
                    />
                  ) : null}

                  {activeSettingsPanel === "cut" ? (
                    <CutOptionsPanel
                      options={cutOptions}
                      bare
                      section="cut"
                      onChange={updateCutOptions}
                      soundtrackFile={soundtrackFile}
                      soundtrackName={soundtrackName}
                      soundtrackPreviewUrl={soundtrackPreviewUrl}
                      soundtrackDuration={soundtrackDuration}
                      uploadingSoundtrack={uploadingSoundtrack}
                      soundtrackError={soundtrackError}
                      onSoundtrackFiles={(files) => void handleSoundtrackFiles(files)}
                      onSoundtrackMetadata={handleSoundtrackMetadata}
                      onClearSoundtrack={handleClearSoundtrack}
                    />
                  ) : null}

                  {activeSettingsPanel === "audio" ? (
                    <CutOptionsPanel
                      options={cutOptions}
                      bare
                      section="audio"
                      onChange={updateCutOptions}
                      soundtrackFile={soundtrackFile}
                      soundtrackName={soundtrackName}
                      soundtrackPreviewUrl={soundtrackPreviewUrl}
                      soundtrackDuration={soundtrackDuration}
                      uploadingSoundtrack={uploadingSoundtrack}
                      soundtrackError={soundtrackError}
                      onSoundtrackFiles={(files) => void handleSoundtrackFiles(files)}
                      onSoundtrackMetadata={handleSoundtrackMetadata}
                      onClearSoundtrack={handleClearSoundtrack}
                    />
                  ) : null}
                </VStack>
              </VStack>
            </Card>
          </VStack>
        </HStack>
      ) : (
        <EmptyState
          icon={<Icon icon={ScissorsGlyph} />}
          title="Select or upload a video to begin"
          description="Place two independent crop regions over any gaming livestream, podcast, or screen recording and preview the 9:16 composition in real time."
        />
      )}
    </VStack>
  );
}
