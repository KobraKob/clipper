"use client";

import { useState, type SyntheticEvent } from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Divider } from "@astryxdesign/core/Divider";
import { FileInput } from "@astryxdesign/core/FileInput";
import { Grid } from "@astryxdesign/core/Grid";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { RadioList, RadioListItem } from "@astryxdesign/core/RadioList";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Slider } from "@astryxdesign/core/Slider";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { CaptionPreviewSwatch } from "@/components/CaptionSwatch";
import { MusicGlyph, SlidersGlyph, SparklesGlyph } from "@/components/StudioIcons";
import { GEMINI_MODEL_OPTIONS, PROVIDER_OPTIONS, providerNote } from "@/lib/api";
import { CAPTION_STYLE_OPTIONS, type CaptionCategory } from "@/lib/captionStyles";
import type { DualFocusRenderMode, Provider, SocialTemplate } from "@/lib/types";

const MAX_SOUNDTRACK_BYTES = 100 * 1024 * 1024;

export type DualFocusCutOptions = {
  renderMode: DualFocusRenderMode;
  clipCount: number;
  provider: Provider;
  geminiModel: string;
  captions: boolean;
  captionStyle: string;
  captionCategory: "all" | CaptionCategory;
  hookOverlay: boolean;
  progressBar: boolean;
  trimSilence: boolean;
  template: SocialTemplate;
  templateDisplayName: string;
  templateHandle: string;
  soundtrackVolume: number;
  soundtrackMode: "auto" | "manual";
  soundtrackStart: number;
  soundtrackEnd: number;
  soundtrackOverflow: "trim" | "loop";
};

export const DEFAULT_DUAL_FOCUS_CUT_OPTIONS: DualFocusCutOptions = {
  renderMode: "single",
  clipCount: 5,
  provider: "local",
  geminiModel: "auto",
  captions: true,
  captionStyle: "bold_pop",
  captionCategory: "all",
  hookOverlay: true,
  progressBar: false,
  trimSilence: false,
  template: "none",
  templateDisplayName: "Your Name",
  templateHandle: "@yourhandle",
  soundtrackVolume: 0.18,
  soundtrackMode: "auto",
  soundtrackStart: 0,
  soundtrackEnd: 0,
  soundtrackOverflow: "trim",
};

const PROVIDERS = PROVIDER_OPTIONS;

const CATEGORY_FILTERS: { value: "all" | CaptionCategory; label: string }[] = [
  { value: "all", label: "All" },
  { value: "bold", label: "Bold" },
  { value: "minimal", label: "Minimal" },
  { value: "creative", label: "Creative" },
];

const SOCIAL_TEMPLATES: { value: SocialTemplate; label: string; note: string }[] = [
  { value: "none", label: "Clean 9:16", note: "Full-bleed dual crop without frame border." },
  { value: "x", label: "X Post", note: "Author header, post title, dual video frame, metrics." },
  { value: "instagram", label: "Instagram", note: "Reel header bar, action row, and caption." },
  { value: "headline", label: "Headline", note: "Editorial headline banner and pull-quote footer." },
];

const SOUNDTRACK_VOLUMES: { value: string; label: string }[] = [
  { value: "0.12", label: "Subtle (12%)" },
  { value: "0.18", label: "Balanced (18%)" },
  { value: "0.25", label: "Noticeable (25%)" },
  { value: "0.32", label: "Loud (32%)" },
];

type CutOptionsPanelProps = {
  options: DualFocusCutOptions;
  bare?: boolean;
  section?: "all" | "cut" | "audio";
  onChange: (patch: Partial<DualFocusCutOptions>) => void;
  soundtrackFile: File | null;
  soundtrackName: string;
  soundtrackPreviewUrl: string;
  soundtrackDuration: number;
  uploadingSoundtrack: boolean;
  soundtrackError: string;
  onSoundtrackFiles: (files: File | File[] | null) => void;
  onSoundtrackMetadata: (duration: number) => void;
  onClearSoundtrack: () => void;
};

/**
 * Full Clipper Cut Studio controls integrated into Dual Focus Crop:
 * single vs AI multi-clip count, provider, burned-in captions (all 13 presets),
 * social card templates, retention overlays, and optional background soundtrack.
 */
export function CutOptionsPanel({
  options,
  bare = false,
  section = "all",
  onChange,
  soundtrackFile,
  soundtrackName,
  soundtrackPreviewUrl,
  soundtrackDuration,
  uploadingSoundtrack,
  soundtrackError,
  onSoundtrackFiles,
  onSoundtrackMetadata,
  onClearSoundtrack,
}: CutOptionsPanelProps) {
  const [extrasOpen, setExtrasOpen] = useState(false);

  const visibleCaptions =
    options.captionCategory === "all"
      ? CAPTION_STYLE_OPTIONS
      : CAPTION_STYLE_OPTIONS.filter((opt) => opt.category === options.captionCategory);
  const selectedTemplateMeta =
    SOCIAL_TEMPLATES.find((t) => t.value === options.template) || SOCIAL_TEMPLATES[0];

  function handleAudioMetadata(e: SyntheticEvent<HTMLAudioElement>) {
    const dur = Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0;
    onSoundtrackMetadata(dur);
  }

  const cutAndCaptionsSection = (
    <VStack gap={4}>
      <HStack justify="between" align="center" wrap="wrap" gap={2}>
        <HStack gap={2} align="center">
          <Icon icon={SparklesGlyph} size="sm" color="accent" />
          <Heading level={3}>Cut Studio &amp; Captions</Heading>
        </HStack>
        <Badge
          label={
            options.renderMode === "ai_clips"
              ? `${options.clipCount} AI ${options.clipCount === 1 ? "clip" : "clips"}`
              : "Single composition"
          }
          variant="neutral"
        />
      </HStack>

      {/* 1. Render Mode & Number of Videos */}
      <SegmentedControl
        label="Render output"
        value={options.renderMode}
        onChange={(val) => onChange({ renderMode: val as DualFocusRenderMode })}
        size="sm"
        layout="fill"
      >
        <SegmentedControlItem value="single" label="Single video (1)" />
        <SegmentedControlItem value="ai_clips" label="AI highlight clips (1–10)" />
      </SegmentedControl>

      {options.renderMode === "ai_clips" ? (
        <VStack gap={3}>
          <Grid columns={{ minWidth: 140, max: 2 }} gap={3}>
            <NumberInput
              label="Clips to render"
              description="Top ranked highlights (1–10)"
              value={options.clipCount}
              onChange={(val) => {
                const next = Math.min(10, Math.max(1, Math.round(Number(val) || 1)));
                onChange({ clipCount: next });
              }}
              min={1}
              max={10}
              step={1}
              width="100%"
            />
            <VStack gap={1}>
              <Text type="label" size="2xs" color="secondary">
                CLIP OUTPUT
              </Text>
              <Text type="supporting" size="2xs" color="secondary">
                Detects viral peaks, transcribes dialogue, generates SEO copy, and renders each clip through Dual Focus.
              </Text>
            </VStack>
          </Grid>
        </VStack>
      ) : null}

      {options.renderMode === "ai_clips" || options.captions ? (
        <VStack gap={2}>
          <SegmentedControl
            label="AI &amp; transcription provider"
            value={options.provider}
            onChange={(val) => onChange({ provider: val as Provider })}
            size="sm"
            layout="fill"
          >
            {PROVIDERS.map((p) => (
              <SegmentedControlItem key={p.value} value={p.value} label={p.label} />
            ))}
          </SegmentedControl>
          <Text type="supporting" size="2xs" color="secondary">
            {providerNote(options.provider)}
          </Text>
          {options.provider === "gemini" ? (
            <Selector
              label="Gemini model"
              size="sm"
              value={options.geminiModel}
              onChange={(val) => onChange({ geminiModel: val })}
              options={GEMINI_MODEL_OPTIONS}
              width="100%"
            />
          ) : null}
        </VStack>
      ) : null}

      <Divider />

      {/* 2. Captions Toggle & All 13 Presets */}
      <Card padding={3} variant="muted">
        <Switch
          label="Burned-in captions"
          description="Transcribe audio and render animated karaoke subtitles"
          value={options.captions}
          onChange={(checked) => onChange({ captions: checked })}
          labelSpacing="spread"
          width="100%"
        />
      </Card>

      {options.captions ? (
        <VStack gap={3}>
          <CaptionPreviewSwatch styleKey={options.captionStyle} size="md" />

          <SegmentedControl
            label="Filter caption styles"
            value={options.captionCategory}
            onChange={(val) => onChange({ captionCategory: val as "all" | CaptionCategory })}
            size="sm"
            layout="fill"
          >
            {CATEGORY_FILTERS.map((cat) => (
              <SegmentedControlItem key={cat.value} value={cat.value} label={cat.label} />
            ))}
          </SegmentedControl>

          <RadioList
            label="Caption preset"
            value={options.captionStyle}
            onChange={(val) => onChange({ captionStyle: val })}
            width="100%"
          >
            {visibleCaptions.map((option) => (
              <RadioListItem
                key={option.key}
                value={option.key}
                label={option.label}
                description={option.description}
                startContent={<CaptionPreviewSwatch styleKey={option.key} size="compact" />}
                endContent={<Badge label={option.category} variant="neutral" />}
              />
            ))}
          </RadioList>
        </VStack>
      ) : (
        <Banner
          status="info"
          title="Captions off"
          description="Video will export clean without burned-in subtitles."
        />
      )}
    </VStack>
  );

  const templateControls = (
    <VStack gap={3}>
      <VStack gap={2}>
        <SegmentedControl
          label="Social card template"
          value={options.template}
          onChange={(val) => onChange({ template: val as SocialTemplate })}
          size="sm"
          layout="fill"
        >
          {SOCIAL_TEMPLATES.map((tpl) => (
            <SegmentedControlItem key={tpl.value} value={tpl.value} label={tpl.label} />
          ))}
        </SegmentedControl>
        <Text type="supporting" size="2xs" color="secondary">
          {selectedTemplateMeta.note}
        </Text>
      </VStack>

      {options.template === "x" || options.template === "instagram" ? (
        <Grid columns={{ minWidth: 140, max: 2 }} gap={3}>
          <TextInput
            label="Display name"
            value={options.templateDisplayName}
            onChange={(val) => onChange({ templateDisplayName: val.slice(0, 40) })}
            width="100%"
          />
          <TextInput
            label="Handle"
            value={options.templateHandle}
            onChange={(val) => {
              const cleaned = val.replace(/\s+/g, "").slice(0, 32);
              onChange({
                templateHandle:
                  cleaned && !cleaned.startsWith("@")
                    ? `@${cleaned.replace(/^@+/, "")}`
                    : cleaned,
              });
            }}
            width="100%"
          />
        </Grid>
      ) : null}
    </VStack>
  );

  const retentionAndAudioControls = (
    <VStack gap={4}>
      <VStack gap={2}>
        <Text type="label" color="secondary">
          RETENTION &amp; PACING
        </Text>
        <Card padding={3} variant="muted">
          <Switch
            label="Hook headline overlay"
            description="Display a bold opening hook headline for the first 2.5s"
            value={options.hookOverlay}
            onChange={(checked) => onChange({ hookOverlay: checked })}
            labelSpacing="spread"
            width="100%"
          />
        </Card>

        <Card padding={3} variant="muted">
          <Switch
            label="Animated progress bar"
            description="Render a subtle bottom timer bar across the clip"
            value={options.progressBar}
            onChange={(checked) => onChange({ progressBar: checked })}
            labelSpacing="spread"
            width="100%"
          />
        </Card>

        {options.renderMode === "ai_clips" ? (
          <Card padding={3} variant="muted">
            <Switch
              label="Trim pauses &amp; filler words"
              description="Remove >0.4s dead air and um/uh pauses before compositing"
              value={options.trimSilence}
              onChange={(checked) => onChange({ trimSilence: checked })}
              labelSpacing="spread"
              width="100%"
            />
          </Card>
        ) : null}
      </VStack>

      <Divider />

      <VStack gap={3}>
        <HStack justify="between" align="center" gap={2}>
          <HStack gap={2} align="center">
            <Icon icon={MusicGlyph} size="xsm" color="accent" />
            <Text type="label">BACKGROUND SOUNDTRACK</Text>
          </HStack>
          {soundtrackName ? (
            <Button label="Remove track" variant="ghost" size="sm" onClick={onClearSoundtrack} />
          ) : null}
        </HStack>

        <FileInput
          label="Upload optional music track"
          description="MP3, WAV, M4A, AAC, OGG, or FLAC up to 100 MB. Ducked under dialogue."
          mode="dropzone"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac"
          maxSize={MAX_SOUNDTRACK_BYTES}
          value={soundtrackFile}
          onChange={onSoundtrackFiles}
          isLoading={uploadingSoundtrack}
          isOptional
          placeholder="Drop audio track or browse"
          status={
            soundtrackError
              ? { type: "error", message: soundtrackError }
              : soundtrackName
                ? { type: "success", message: `Attached: ${soundtrackName}` }
                : undefined
          }
          statusVariant="detached"
        />

        {soundtrackName ? (
          <VStack gap={3}>
            {soundtrackPreviewUrl ? (
              <Card padding={2} variant="muted">
                <audio
                  controls
                  preload="metadata"
                  src={soundtrackPreviewUrl}
                  className="w-full"
                  onLoadedMetadata={handleAudioMetadata}
                />
              </Card>
            ) : null}

            <SegmentedControl
              label="Music section selection"
              value={options.soundtrackMode}
              onChange={(val) => onChange({ soundtrackMode: val as "auto" | "manual" })}
              size="sm"
              layout="fill"
            >
              <SegmentedControlItem value="auto" label="Auto AI match" />
              <SegmentedControlItem value="manual" label="Manual section" />
            </SegmentedControl>

            {options.soundtrackMode === "manual" ? (
              <VStack gap={3}>
                {soundtrackDuration > 0.2 ? (
                  <Slider
                    label="Selected section range"
                    value={[
                      Math.min(options.soundtrackStart, soundtrackDuration),
                      Math.min(
                        Math.max(options.soundtrackStart + 0.1, options.soundtrackEnd || soundtrackDuration),
                        soundtrackDuration,
                      ),
                    ]}
                    onChange={(val: number | [number, number]) => {
                      if (Array.isArray(val) && val.length === 2) {
                        onChange({
                          soundtrackStart: Number(val[0].toFixed(1)),
                          soundtrackEnd: Number(val[1].toFixed(1)),
                        });
                      }
                    }}
                    min={0}
                    max={Number(soundtrackDuration.toFixed(1))}
                    step={0.1}
                    minStepsBetweenThumbs={2}
                    formatValue={(v) => `${v.toFixed(1)}s`}
                    valueDisplay="text"
                    width="100%"
                  />
                ) : null}

                <Grid columns={{ minWidth: 120, max: 2 }} gap={3}>
                  <NumberInput
                    label="Start (sec)"
                    value={options.soundtrackStart}
                    onChange={(val) =>
                      onChange({ soundtrackStart: Math.max(0, Number(val) || 0) })
                    }
                    min={0}
                    max={soundtrackDuration > 0 ? soundtrackDuration : undefined}
                    step={0.1}
                    width="100%"
                  />
                  <NumberInput
                    label="End (sec)"
                    value={options.soundtrackEnd || soundtrackDuration}
                    onChange={(val) =>
                      onChange({ soundtrackEnd: Math.max(0.1, Number(val) || 0.1) })
                    }
                    min={0.1}
                    max={soundtrackDuration > 0 ? soundtrackDuration : undefined}
                    step={0.1}
                    width="100%"
                  />
                </Grid>

                <SegmentedControl
                  label="When track is shorter than clip"
                  value={options.soundtrackOverflow}
                  onChange={(val) => onChange({ soundtrackOverflow: val as "trim" | "loop" })}
                  size="sm"
                  layout="fill"
                >
                  <SegmentedControlItem value="trim" label="Trim to clip" />
                  <SegmentedControlItem value="loop" label="Loop selection" />
                </SegmentedControl>
              </VStack>
            ) : null}

            <SegmentedControl
              label="Soundtrack mix level"
              value={String(options.soundtrackVolume)}
              onChange={(val) => onChange({ soundtrackVolume: Number(val) })}
              size="sm"
              layout="fill"
            >
              {SOUNDTRACK_VOLUMES.map((vol) => (
                <SegmentedControlItem key={vol.value} value={vol.value} label={vol.label} />
              ))}
            </SegmentedControl>
          </VStack>
        ) : null}
      </VStack>
    </VStack>
  );

  const body =
    section === "cut" ? (
      <VStack gap={4}>
        {cutAndCaptionsSection}
        <Divider />
        {templateControls}
      </VStack>
    ) : section === "audio" ? (
      retentionAndAudioControls
    ) : (
      <VStack gap={4}>
        {cutAndCaptionsSection}
        <Divider />
        <Collapsible
          isOpen={extrasOpen}
          onOpenChange={setExtrasOpen}
          trigger={
            <HStack gap={2} align="center">
              <Icon icon={SlidersGlyph} size="xsm" color="accent" />
              <Text type="label">TEMPLATES, RETENTION &amp; SOUNDTRACK</Text>
            </HStack>
          }
        >
          <VStack gap={4} paddingBlockStart={3}>
            {templateControls}
            {retentionAndAudioControls}
          </VStack>
        </Collapsible>
      </VStack>
    );

  if (bare) {
    return body;
  }

  return (
    <Card padding={4} variant="default">
      {body}
    </Card>
  );
}
