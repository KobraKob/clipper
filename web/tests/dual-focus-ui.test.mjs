import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LayerProvider } from "@astryxdesign/core/Layer";
import { Theme } from "@astryxdesign/core/theme";
import { chopShopTheme } from "../src/themes/chop-shop/chopShopTheme.ts";
import {
  DEFAULT_DUAL_FOCUS_SETTINGS,
  cloneDualFocusSettings,
} from "../src/lib/dualFocusSchema.ts";
import { CropRegionOverlay } from "../src/components/DualFocusCrop/CropRegionOverlay.tsx";
import { DualFocusCropEditor } from "../src/components/DualFocusCrop/DualFocusCropEditor.tsx";
import { DualFocusTimelineControls } from "../src/components/DualFocusCrop/DualFocusTimelineControls.tsx";
import { RegionSettingsPanel } from "../src/components/DualFocusCrop/RegionSettingsPanel.tsx";
import { SourceVideoPreview } from "../src/components/DualFocusCrop/SourceVideoPreview.tsx";
import { CompositionControls } from "../src/components/DualFocusCrop/CompositionControls.tsx";
import { CompositionPreview } from "../src/components/DualFocusCrop/CompositionPreview.tsx";
import {
  CutOptionsPanel,
  DEFAULT_DUAL_FOCUS_CUT_OPTIONS,
} from "../src/components/DualFocusCrop/CutOptionsPanel.tsx";
import { CAPTION_STYLE_OPTIONS } from "../src/lib/captionStyles.ts";
import { ClipCard } from "../src/components/ClipCard.tsx";
import {
  buildDualFocusSettingsPayload,
  formatJobSourceLabel,
  pollDualFocusJobStep,
  saveDualFocusDraftStep,
  stripUploadPrefix,
} from "../src/lib/dualFocusEditorHelpers.ts";

function renderWithTheme(node) {
  return renderToStaticMarkup(
    React.createElement(
      Theme,
      { theme: chopShopTheme, mode: "dark" },
      React.createElement(LayerProvider, null, node),
    ),
  );
}

test("DualFocusCrop components follow Astryx zero-div/span rules", () => {
  const dir = path.resolve("src/components/DualFocusCrop");
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".tsx"));
  assert.ok(files.length >= 7);

  for (const file of files) {
    const content = fs.readFileSync(path.join(dir, file), "utf8");
    assert.doesNotMatch(content, /<div[\s>]/, `Found raw <div> in ${file}`);
    assert.doesNotMatch(content, /<span[\s>]/, `Found raw <span> in ${file}`);
  }
  const swatchContent = fs.readFileSync(path.resolve("src/components/CaptionSwatch.tsx"), "utf8");
  assert.doesNotMatch(swatchContent, /<div[\s>]/);
  assert.doesNotMatch(swatchContent, /<span[\s>]/);
});

test("CutOptionsPanel renders render-mode, clip count, captions presets, templates, and soundtrack controls", () => {
  const aiHtml = renderWithTheme(
    React.createElement(CutOptionsPanel, {
      options: { ...DEFAULT_DUAL_FOCUS_CUT_OPTIONS, renderMode: "ai_clips", captions: true },
      onChange: () => {},
      soundtrackFile: null,
      soundtrackName: "",
      soundtrackPreviewUrl: "",
      soundtrackDuration: 0,
      uploadingSoundtrack: false,
      soundtrackError: "",
      onSoundtrackFiles: () => {},
      onSoundtrackMetadata: () => {},
      onClearSoundtrack: () => {},
    }),
  );

  assert.match(aiHtml, /Cut Studio &amp; Captions/);
  assert.match(aiHtml, /Single video \(1\)/);
  assert.match(aiHtml, /AI highlight clips/);
  assert.match(aiHtml, /Clips to render/);
  assert.match(aiHtml, /Gemini/);
  assert.match(aiHtml, /Burned-in captions/);
  for (const styleOpt of CAPTION_STYLE_OPTIONS) {
    assert.match(aiHtml, new RegExp(styleOpt.label));
  }
  assert.match(aiHtml, /TEMPLATES, RETENTION &amp; SOUNDTRACK/);

  const geminiHtml = renderWithTheme(
    React.createElement(CutOptionsPanel, {
      options: {
        ...DEFAULT_DUAL_FOCUS_CUT_OPTIONS,
        renderMode: "ai_clips",
        provider: "gemini",
        geminiModel: "gemini-3.5-flash-lite",
        captions: true,
      },
      onChange: () => {},
      soundtrackFile: null,
      soundtrackName: "",
      soundtrackPreviewUrl: "",
      soundtrackDuration: 0,
      uploadingSoundtrack: false,
      soundtrackError: "",
      onSoundtrackFiles: () => {},
      onSoundtrackMetadata: () => {},
      onClearSoundtrack: () => {},
    }),
  );
  assert.match(geminiHtml, /Gemini model/);
  assert.match(geminiHtml, /Gemini 3\.5 Flash-Lite/);
});

test("CropRegionOverlay renders both independent regions and all 8 accessible resize handles for selected region", () => {
  const settings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  const html = renderWithTheme(
    React.createElement(CropRegionOverlay, {
      regions: settings.regions,
      selectedRegion: "a",
      renderedBounds: { offsetX: 0, offsetY: 50, renderedW: 640, renderedH: 360 },
      activeDragKey: null,
      onSelectRegion: () => {},
      onMoveStart: () => {},
      onResizeStart: () => {},
      onPointerMove: () => {},
      onPointerEnd: () => {},
      onKeyboardNudge: () => {},
      onKeyboardResize: () => {},
    }),
  );

  assert.match(html, /Crop region A: Focus 1/);
  assert.match(html, /Crop region B: Focus 2/);
  for (const label of [
    "top-left corner",
    "top edge",
    "top-right corner",
    "right edge",
    "bottom-right corner",
    "bottom edge",
    "bottom-left corner",
    "left edge",
  ]) {
    assert.ok(html.includes(`Resize A (Focus 1) ${label}`), `Missing handle: ${label}`);
  }
});

test("DualFocusTimelineControls, RegionSettingsPanel, CompositionControls, and CompositionPreview render accessible controls", () => {
  const settings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);

  const timelineHtml = renderWithTheme(
    React.createElement(DualFocusTimelineControls, {
      currentTime: 12.5,
      duration: 60,
      isPlaying: false,
      isMuted: true,
      disabled: false,
      onTogglePlay: () => {},
      onSeek: () => {},
      onStep: () => {},
      onToggleMute: () => {},
    }),
  );
  assert.match(timelineHtml, /Static regions — applied for entire clip/);
  assert.match(timelineHtml, /0:12\.5 \/ 1:00\.0/);

  const regionPanelHtml = renderWithTheme(
    React.createElement(RegionSettingsPanel, {
      regions: settings.regions,
      selectedRegion: "b",
      sourceWidth: 1920,
      sourceHeight: 1080,
      minWidth: 0.04,
      minHeight: 0.04,
      onSelectRegion: () => {},
      onUpdateField: () => {},
      onChangeLabel: () => {},
      onResetRegion: () => {},
    }),
  );
  assert.match(regionPanelHtml, /Region A — Focus 1/);
  assert.match(regionPanelHtml, /Region B — Focus 2/);
  assert.match(regionPanelHtml, /X \(%\)/);
  assert.match(regionPanelHtml, /Width \(%\)/);

  const controlsHtml = renderWithTheme(
    React.createElement(CompositionControls, {
      settings,
      duration: 60,
      encoder: "auto",
      loudnorm: true,
      onChangeComposition: () => {},
      onChangeOutput: () => {},
      onChangeTrim: () => {},
      onSwapRegions: () => {},
      onChangeEncoder: () => {},
      onChangeLoudnorm: () => {},
    }),
  );
  assert.match(controlsHtml, /Stacked/);
  assert.match(controlsHtml, /Equal Split/);
  assert.match(controlsHtml, /Swap A ↔ B/);

  const previewHtml = renderWithTheme(
    React.createElement(CompositionPreview, {
      canvasRef: { current: null },
      settings,
      hasVideoFrame: false,
      previewError: "",
    }),
  );
  assert.match(previewHtml, /LIVE 9:16 OUTPUT PREVIEW/);
  assert.match(previewHtml, /1080 × 1920/);
  assert.match(previewHtml, /<canvas/);
});

test("SourceVideoPreview uses preload=auto with overflow-hidden on video, and CropRegionOverlay allows unclipped edge handles", () => {
  const settings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  settings.regions.a = { label: "Edge", x: 0, y: 0, width: 1, height: 1 };

  const sourcePreviewHtml = renderWithTheme(
    React.createElement(SourceVideoPreview, {
      videoRef: { current: null },
      containerRef: { current: null },
      videoSrc: "/api/dual-focus/media?sourceType=upload&fileName=demo.mp4",
      regions: settings.regions,
      selectedRegion: "a",
      renderedBounds: { offsetX: 0, offsetY: 0, renderedW: 640, renderedH: 360 },
      activeDragKey: null,
      isLoadingMetadata: false,
      loadError: "",
      onLoadedMetadata: () => {},
      onFrameReady: () => {},
      onVideoError: () => {},
      onTimeUpdate: () => {},
      onPlayStateChange: () => {},
      onSelectRegion: () => {},
      onMoveStart: () => {},
      onResizeStart: () => {},
      onPointerMove: () => {},
      onPointerEnd: () => {},
      onKeyboardNudge: () => {},
      onKeyboardResize: () => {},
    }),
  );

  assert.match(sourcePreviewHtml, /<video[^>]*preload="auto"/);
  assert.match(sourcePreviewHtml, /<video[^>]*class="[^"]*overflow-hidden[^"]*rounded-lg/);
  assert.doesNotMatch(sourcePreviewHtml, /aria-label="Source video crop overlay"[^>]*overflow-hidden/);

  const overlaySource = fs.readFileSync(
    path.resolve("src/components/DualFocusCrop/CropRegionOverlay.tsx"),
    "utf8",
  );
  assert.doesNotMatch(overlaySource, /overflow-hidden/);
  assert.match(overlaySource, /isolation:\s*"isolate"/);
  assert.match(overlaySource, /zIndex:\s*0/);
});

test("ClipCard protects Dual Focus clips from single-stream re-render while keeping export and copy actions", () => {
  const dfSettings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  dfSettings.regions.a.label = "Facecam";
  dfSettings.regions.b.label = "Gameplay";

  const dualFocusClip = {
    id: "clip-1",
    title: "Facecam + Gameplay (Stacked)",
    hook: "Facecam & Gameplay",
    reason: "Dual Focus Crop (stacked, 1080x1920, cover).",
    score: 100,
    start: 0,
    end: 15,
    text: "Facecam & Gameplay",
    kept: true,
    loudnorm: true,
    dualFocusSettings: dfSettings,
  };

  const dfHtml = renderWithTheme(
    React.createElement(ClipCard, {
      jobId: "job-df-123",
      clip: dualFocusClip,
      busy: false,
      captionsEnabled: false,
      onKeep: () => {},
      onTimes: () => {},
      onRerender: async () => {},
    }),
  );

  assert.match(dfHtml, /Dual Focus/);
  assert.match(dfHtml, /DUAL FOCUS COMPOSITION/);
  assert.match(dfHtml, /Open in Dual Focus Editor/);
  assert.match(dfHtml, /href="\/dual-focus\?jobId=job-df-123"/);
  assert.match(dfHtml, /Drop/);
  assert.match(dfHtml, /Copy &amp; A\/B/);
  assert.match(dfHtml, /Download MP4/);
  assert.match(dfHtml, /Cover JPG/);
  assert.match(dfHtml, /Metadata JSON/);
  assert.doesNotMatch(dfHtml, /Re-render clip/);
  assert.doesNotMatch(dfHtml, /Apply &amp; re-render/);
  assert.doesNotMatch(dfHtml, /Social template/);
  assert.doesNotMatch(dfHtml, /Start \(sec\)/);

  const regularClip = {
    ...dualFocusClip,
    id: "clip-2",
    title: "Standard Highlight",
    dualFocusSettings: undefined,
    captionStyle: "bold_pop",
  };

  const regularHtml = renderWithTheme(
    React.createElement(ClipCard, {
      jobId: "job-reg-456",
      clip: regularClip,
      busy: false,
      captionsEnabled: true,
      onKeep: () => {},
      onTimes: () => {},
      onRerender: async () => {},
    }),
  );

  assert.match(regularHtml, /Trim &amp; Style/);
  assert.match(regularHtml, /Re-render clip/);
  assert.match(regularHtml, /Social template/);
  assert.doesNotMatch(regularHtml, /Open in Dual Focus Editor/);
});

test("DualFocusCropEditor shows Save draft only when opened with a job source", () => {
  const emptyHtml = renderWithTheme(React.createElement(DualFocusCropEditor, {}));
  assert.doesNotMatch(emptyHtml, /Save draft/);
  assert.match(emptyHtml, /Render 9:16/);

  const jobHtml = renderWithTheme(
    React.createElement(DualFocusCropEditor, { initialJobId: "job-abc123" }),
  );
  assert.match(jobHtml, /Save draft/);
  assert.match(jobHtml, /<video[^>]*preload="auto"/);
  assert.match(jobHtml, /Editing controls/);
  for (const panel of ["Regions", "Layout", "Cut", "Audio"]) {
    assert.ok(jobHtml.includes(panel), `Missing compact editor panel: ${panel}`);
  }
  assert.match(jobHtml, /Change source/);
  assert.doesNotMatch(jobHtml, /Drop source video here or browse/);
});

test("dualFocusEditorHelpers prevent polling cancellation race, handle fallback, save drafts, and strip upload prefixes", async () => {
  const baseJob = {
    id: "job-poll-1",
    mode: "dual_focus",
    source: "C:\\clipper\\workdir\\uploads\\1764000000000_a1b2c3d4-e5f6_match.mp4",
    sourceKind: "file",
    clipCount: 1,
    provider: "local",
    vertical: true,
    captions: false,
    captionStyle: "bold_pop",
    layout: "dual_focus",
    template: "none",
    templateDisplayName: "Your Name",
    templateHandle: "@yourhandle",
    createdAt: 1,
    startedAt: 1,
    status: "running",
    clips: [],
    stageIndex: 5,
    stageId: "reframe",
    progress: 0.4,
  };

  assert.equal(
    stripUploadPrefix("1764000000000_a1b2c3d4-e5f6_match.mp4"),
    "match.mp4",
  );
  assert.equal(formatJobSourceLabel(baseJob), "match.mp4");
  assert.equal(
    formatJobSourceLabel({ id: "job-url", sourceKind: "url", source: "https://example.com/v.mp4" }),
    "https://example.com/v.mp4",
  );

  // 1. Regression test for polling cancellation race:
  // Simulate React useEffect cleanup setting `cancelled = true` immediately when status transitions to "done"
  let renderJob = { ...baseJob };
  let cancelled = false;
  let terminalCalled = false;
  const completedJob = {
    ...baseJob,
    status: "done",
    stageId: "done",
    progress: 1,
    clips: [
      {
        id: "clip-1",
        title: "Focus 1 + Focus 2 (Stacked)",
        hook: "Focus 1 & Focus 2",
        reason: "Dual Focus Crop",
        score: 100,
        start: 0,
        end: 10,
        text: "Focus 1 & Focus 2",
        kept: true,
      },
    ],
  };

  await pollDualFocusJobStep({
    jobId: baseJob.id,
    fetchStatus: async () => ({
      id: baseJob.id,
      status: "done",
      stageIndex: 7,
      stageId: "done",
      progress: 1,
      progressMessage: "Done",
    }),
    fetchFullJob: async () => completedJob,
    isCancelled: () => cancelled,
    onJobUpdate: (updater) => {
      renderJob = updater(renderJob);
      if (renderJob.status === "done" || renderJob.status === "error") {
        cancelled = true;
      }
    },
    onTerminal: () => {
      terminalCalled = true;
    },
  });

  assert.equal(renderJob.status, "done");
  assert.equal(renderJob.clips.length, 1);
  assert.equal(renderJob.clips[0].id, "clip-1");
  assert.equal(terminalCalled, true);

  // 2. Fallback when fetchFullJob rejects: status still transitions cleanly to error/done
  let fallbackJob = { ...baseJob };
  let fallbackCancelled = false;
  await pollDualFocusJobStep({
    jobId: baseJob.id,
    fetchStatus: async () => ({
      id: baseJob.id,
      status: "error",
      stageIndex: 5,
      stageId: "reframe",
      progress: 0,
      error: "Render failed",
    }),
    fetchFullJob: async () => {
      throw new Error("Network error");
    },
    isCancelled: () => fallbackCancelled,
    onJobUpdate: (updater) => {
      fallbackJob = updater(fallbackJob);
      if (fallbackJob.status === "done" || fallbackJob.status === "error") {
        fallbackCancelled = true;
      }
    },
  });
  assert.equal(fallbackJob.status, "error");
  assert.equal(fallbackJob.error, "Render failed");

  // 3. Draft save payload builder and save helper
  const settings = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  const unloadedPayload = buildDualFocusSettingsPayload(settings, {
    width: 1920,
    height: 1080,
    duration: 0,
    metadataLoaded: false,
  });
  assert.equal(unloadedPayload.source, undefined);

  let savedArg = null;
  const savedResult = await saveDualFocusDraftStep({
    jobId: baseJob.id,
    validatedSettings: settings,
    sourceMeta: { width: 1280, height: 720, duration: 24, metadataLoaded: true },
    saveDraft: async (id, payload) => {
      savedArg = { id, payload };
      return { ...baseJob, dualFocusSettings: payload };
    },
  });
  assert.equal(savedArg.id, baseJob.id);
  assert.deepEqual(savedArg.payload.source, { width: 1280, height: 720, duration: 24 });
  assert.deepEqual(savedResult.job.dualFocusSettings, savedResult.payload);
});
