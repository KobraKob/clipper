"use client";

import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { Divider } from "@astryxdesign/core/Divider";
import { Grid } from "@astryxdesign/core/Grid";
import { Icon } from "@astryxdesign/core/Icon";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Slider } from "@astryxdesign/core/Slider";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { RefreshGlyph, SlidersGlyph } from "@/components/StudioIcons";
import {
  BACKGROUND_COLOR_PRESETS,
  OUTPUT_PRESETS,
  normalizeHexColor,
  type DualFocusBackgroundType,
  type DualFocusComposition,
  type DualFocusCropSettings,
  type DualFocusFit,
  type DualFocusLayout,
  type DualFocusOutput,
  type DualFocusPipPosition,
  type DualFocusTrim,
  type RegionKey,
} from "@/lib/dualFocusSchema";
import type { VideoEncoder } from "@/lib/types";
import { useState } from "react";

type CompositionControlsProps = {
  settings: DualFocusCropSettings;
  duration: number;
  allowTrim?: boolean;
  bare?: boolean;
  section?: "all" | "composition" | "export";
  encoder: VideoEncoder;
  loudnorm: boolean;
  onChangeComposition: (
    patch: Partial<Omit<DualFocusComposition, "background" | "pictureInPicture">> & {
      background?: Partial<DualFocusComposition["background"]>;
      pictureInPicture?: Partial<DualFocusComposition["pictureInPicture"]>;
    },
  ) => void;
  onChangeOutput: (patch: Partial<DualFocusOutput>) => void;
  onChangeTrim: (trim: DualFocusTrim | undefined) => void;
  onSwapRegions: () => void;
  onChangeEncoder: (encoder: VideoEncoder) => void;
  onChangeLoudnorm: (loudnorm: boolean) => void;
};

function ColorSwatchIcon({ hex }: { hex: string }) {
  return (
    <svg viewBox="0 0 12 12" className="h-3 w-3 rounded-xs" aria-hidden="true">
      <rect x="0.5" y="0.5" width="11" height="11" rx="2" fill={hex} stroke="rgba(255,255,255,0.4)" />
    </svg>
  );
}

export function CompositionControls({
  settings,
  duration,
  allowTrim = true,
  bare = false,
  section = "all",
  encoder,
  loudnorm,
  onChangeComposition,
  onChangeOutput,
  onChangeTrim,
  onSwapRegions,
  onChangeEncoder,
  onChangeLoudnorm,
}: CompositionControlsProps) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [prevBgColor, setPrevBgColor] = useState(settings.composition.background.color);
  const [hexDraft, setHexDraft] = useState(settings.composition.background.color);

  if (settings.composition.background.color !== prevBgColor) {
    setPrevBgColor(settings.composition.background.color);
    setHexDraft(settings.composition.background.color);
  }

  const comp = settings.composition;
  const outputPresetId = `${settings.output.width}x${settings.output.height}`;
  const trimEnabled = Boolean(settings.trim);

  const compositionFields = (
    <VStack gap={4}>
        <HStack justify="between" align="center" wrap="wrap" gap={2}>
          <Text type="label" color="secondary">
            COMPOSITION LAYOUT
          </Text>
          <Button
            label="Swap A ↔ B"
            variant="secondary"
            size="sm"
            icon={<Icon icon={RefreshGlyph} size="xsm" />}
            onClick={onSwapRegions}
          />
        </HStack>

        <SegmentedControl
          label="Layout template"
          value={comp.layout}
          onChange={(val) => onChangeComposition({ layout: val as DualFocusLayout })}
          layout="fill"
        >
          <SegmentedControlItem value="stacked" label="Stacked" />
          <SegmentedControlItem value="picture_in_picture" label="PiP" />
          <SegmentedControlItem value="equal_split" label="Equal Split" />
        </SegmentedControl>

        <SegmentedControl
          label={comp.layout === "picture_in_picture" ? "Main background region" : "Top / primary panel"}
          value={comp.primaryRegion}
          onChange={(val) => onChangeComposition({ primaryRegion: val as RegionKey })}
          layout="fill"
        >
          <SegmentedControlItem
            value="a"
            label={`A: ${settings.regions.a.label}`}
          />
          <SegmentedControlItem
            value="b"
            label={`B: ${settings.regions.b.label}`}
          />
        </SegmentedControl>

        {comp.layout === "stacked" || comp.layout === "equal_split" ? (
          <VStack gap={3}>
            <Slider
              label="Panel gap"
              value={comp.gap}
              min={0}
              max={64}
              step={2}
              valueDisplay="text"
              formatValue={(v) => `${Math.round(v)} px`}
              width="100%"
              onChange={(v: number) => onChangeComposition({ gap: Math.round(v) })}
            />
            {comp.layout === "stacked" ? (
              <Slider
                label="Top panel height share"
                value={Math.round(comp.splitRatio * 100)}
                min={20}
                max={80}
                step={2}
                valueDisplay="text"
                formatValue={(v) => `${Math.round(v)}%`}
                width="100%"
                onChange={(v: number) => onChangeComposition({ splitRatio: v / 100 })}
              />
            ) : null}
          </VStack>
        ) : null}

        {comp.layout === "picture_in_picture" ? (
          <VStack gap={3}>
            <Slider
              label="Overlay size"
              value={Math.round(comp.pictureInPicture.scale * 100)}
              min={15}
              max={60}
              step={1}
              valueDisplay="text"
              formatValue={(v) => `${Math.round(v)}% width`}
              width="100%"
              onChange={(v: number) =>
                onChangeComposition({ pictureInPicture: { scale: v / 100 } })
              }
            />
            <Selector
              label="Overlay corner position"
              value={comp.pictureInPicture.position}
              onChange={(val) =>
                onChangeComposition({
                  pictureInPicture: { position: val as DualFocusPipPosition },
                })
              }
              options={[
                { value: "top-left", label: "Top left" },
                { value: "top-right", label: "Top right" },
                { value: "bottom-left", label: "Bottom left" },
                { value: "bottom-right", label: "Bottom right" },
              ]}
              width="100%"
            />
          </VStack>
        ) : null}

        <Divider />

        <Grid columns={{ minWidth: 140, max: 2 }} gap={3}>
          <SegmentedControl
            label="Panel fit mode"
            value={settings.output.fit}
            onChange={(val) => onChangeOutput({ fit: val as DualFocusFit })}
            layout="fill"
          >
            <SegmentedControlItem value="cover" label="Cover" />
            <SegmentedControlItem value="contain" label="Contain" />
          </SegmentedControl>

          <SegmentedControl
            label="Background fill"
            value={comp.background.type}
            onChange={(val) =>
              onChangeComposition({ background: { type: val as DualFocusBackgroundType } })
            }
            layout="fill"
          >
            <SegmentedControlItem value="solid" label="Solid" />
            <SegmentedControlItem value="blurred" label="Blurred" />
          </SegmentedControl>
        </Grid>

        {comp.background.type === "solid" ? (
          <VStack gap={2}>
            <HStack gap={1.5} wrap="wrap" align="center">
              {BACKGROUND_COLOR_PRESETS.map((preset) => (
                <Button
                  key={preset.color}
                  label={preset.label}
                  size="sm"
                  variant={comp.background.color === preset.color ? "primary" : "secondary"}
                  icon={<ColorSwatchIcon hex={preset.color} />}
                  onClick={() => {
                    setHexDraft(preset.color);
                    onChangeComposition({ background: { color: preset.color } });
                  }}
                />
              ))}
            </HStack>
            <TextInput
              label="Custom fill hex"
              value={hexDraft}
              onChange={(val) => {
                setHexDraft(val);
                const valid = normalizeHexColor(val);
                if (valid) {
                  onChangeComposition({ background: { color: valid } });
                }
              }}
              placeholder="#000000"
              status={
                normalizeHexColor(hexDraft)
                  ? undefined
                  : { type: "error", message: "Enter a valid hex color such as #000000." }
              }
              width="100%"
            />
          </VStack>
        ) : null}

        <Selector
          label="Output resolution"
          value={
            OUTPUT_PRESETS.some((p) => p.id === outputPresetId)
              ? outputPresetId
              : OUTPUT_PRESETS[0].id
          }
          onChange={(val) => {
            const preset = OUTPUT_PRESETS.find((p) => p.id === val);
            if (preset) {
              onChangeOutput({ width: preset.width, height: preset.height });
            }
          }}
          options={OUTPUT_PRESETS.map((p) => ({ value: p.id, label: p.label }))}
          width="100%"
        />
    </VStack>
  );

  const exportFields = (
    <VStack gap={3}>
      {allowTrim ? (
        <>
          <Card padding={3} variant="muted">
            <Switch
              label="Custom time range"
              description="Leave off to export the full source duration"
              value={trimEnabled}
              onChange={(checked) => {
                if (checked) {
                  const maxEnd = duration > 0 ? Math.min(duration, 60) : 30;
                  onChangeTrim({ start: 0, end: Math.max(0.5, Number(maxEnd.toFixed(1))) });
                } else {
                  onChangeTrim(undefined);
                }
              }}
              labelSpacing="spread"
              width="100%"
            />
          </Card>

          {settings.trim ? (
            <Grid columns={{ minWidth: 120, max: 2 }} gap={3}>
              <NumberInput
                label="Start (sec)"
                value={settings.trim.start}
                onChange={(val) =>
                  onChangeTrim({
                    start: Math.max(0, Number(val) || 0),
                    end: settings.trim!.end,
                  })
                }
                min={0}
                max={duration > 0 ? Math.max(0, duration - 0.2) : undefined}
                step={0.5}
                width="100%"
              />
              <NumberInput
                label="End (sec)"
                value={settings.trim.end}
                onChange={(val) =>
                  onChangeTrim({
                    start: settings.trim!.start,
                    end: Math.max(0.2, Number(val) || 0.2),
                  })
                }
                min={0.2}
                max={duration > 0 ? duration : undefined}
                step={0.5}
                width="100%"
              />
            </Grid>
          ) : null}
        </>
      ) : (
        <Banner
          status="info"
          title="Automatic highlight timing active"
          description="AI Highlight Clips selects multiple viral moments from the full video, so manual trim is disabled."
        />
      )}

      <Card padding={3} variant="muted">
        <Switch
          label="Loudness normalization (-14 LUFS)"
          description="Normalize source audio level when audio stream is present"
          value={loudnorm}
          onChange={onChangeLoudnorm}
          labelSpacing="spread"
          width="100%"
        />
      </Card>

      <Selector
        label="Video encoder"
        value={encoder}
        onChange={(val) => onChangeEncoder(val as VideoEncoder)}
        options={[
          { value: "auto", label: "Auto (GPU preferred with CPU fallback)" },
          { value: "h264_nvenc", label: "NVIDIA NVENC" },
          { value: "libx264", label: "CPU (libx264)" },
          { value: "h264_qsv", label: "Intel QSV" },
        ]}
        width="100%"
      />
    </VStack>
  );

  const body =
    section === "composition" ? (
      compositionFields
    ) : section === "export" ? (
      <VStack gap={3}>
        <Text type="label" color="secondary">
          CLIP RANGE &amp; ENCODING
        </Text>
        {exportFields}
      </VStack>
    ) : (
      <VStack gap={4}>
        {compositionFields}
        <Collapsible
          isOpen={advancedOpen}
          onOpenChange={setAdvancedOpen}
          trigger={
            <HStack gap={2} align="center">
              <Icon icon={SlidersGlyph} size="xsm" color="accent" />
              <Text type="label">EXPORT &amp; CLIP RANGE OPTIONS</Text>
            </HStack>
          }
        >
          <VStack gap={3} paddingBlockStart={3}>
            {exportFields}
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
