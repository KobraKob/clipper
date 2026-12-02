"use client";

import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { Grid } from "@astryxdesign/core/Grid";
import { Icon } from "@astryxdesign/core/Icon";
import { List, ListItem } from "@astryxdesign/core/List";
import { NumberInput } from "@astryxdesign/core/NumberInput";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { RefreshGlyph } from "@/components/StudioIcons";
import {
  REGION_LABEL_PRESETS,
  type CropRegion,
  type RegionKey,
} from "@/lib/dualFocusSchema";
import { computeSourceCropPixels } from "@/lib/dualFocusGeometry";

type RegionSettingsPanelProps = {
  regions: { a: CropRegion; b: CropRegion };
  selectedRegion: RegionKey;
  sourceWidth: number;
  sourceHeight: number;
  minWidth: number;
  minHeight: number;
  bare?: boolean;
  onSelectRegion: (key: RegionKey) => void;
  onUpdateField: (key: RegionKey, field: "x" | "y" | "width" | "height", normalizedValue: number) => void;
  onChangeLabel: (key: RegionKey, label: string) => void;
  onResetRegion: (key: RegionKey) => void;
};

function toPct(n: number): number {
  return Math.round(n * 1000) / 10;
}

export function RegionSettingsPanel({
  regions,
  selectedRegion,
  sourceWidth,
  sourceHeight,
  minWidth,
  minHeight,
  bare = false,
  onSelectRegion,
  onUpdateField,
  onChangeLabel,
  onResetRegion,
}: RegionSettingsPanelProps) {
  const activeRegion = regions[selectedRegion];
  const activePixels = computeSourceCropPixels(activeRegion, sourceWidth, sourceHeight);

  const regionOrder: { key: RegionKey; code: string; dot: "accent" | "warning" }[] = [
    { key: "a", code: "Region A", dot: "accent" },
    { key: "b", code: "Region B", dot: "warning" },
  ];

  const body = (
    <VStack gap={4}>
        <HStack justify="between" align="center">
          <Text type="label" color="secondary">
            FOCUS REGIONS
          </Text>
          <Button
            label={`Reset ${selectedRegion === "a" ? "Region A" : "Region B"}`}
            variant="ghost"
            size="sm"
            icon={<Icon icon={RefreshGlyph} size="xsm" />}
            onClick={() => onResetRegion(selectedRegion)}
          />
        </HStack>

        {/* Layer list for precise region selection */}
        <List hasDividers density="compact" aria-label="Crop region layers">
          {regionOrder.map((item) => {
            const region = regions[item.key];
            const px = computeSourceCropPixels(region, sourceWidth, sourceHeight);
            const isSelected = selectedRegion === item.key;

            return (
              <ListItem
                key={item.key}
                itemKey={item.key}
                isSelected={isSelected}
                onClick={() => onSelectRegion(item.key)}
                startContent={<StatusDot variant={item.dot} label={item.code} />}
                label={`${item.code} — ${region.label}`}
                description={`${px.width} × ${px.height} px at (${px.x}, ${px.y})`}
                endContent={
                  <Text type="code" size="2xs" color={isSelected ? "accent" : "secondary"}>
                    {isSelected ? "Editing" : "Select"}
                  </Text>
                }
              />
            );
          })}
        </List>

        <Divider />

        {/* Selected region precision controls */}
        <VStack gap={3}>
          <TextInput
            label={`Label (${selectedRegion === "a" ? "Region A" : "Region B"})`}
            value={activeRegion.label}
            onChange={(val) => onChangeLabel(selectedRegion, val)}
            placeholder={selectedRegion === "a" ? "Focus 1" : "Focus 2"}
            width="100%"
          />

          <HStack gap={1.5} wrap="wrap">
            {REGION_LABEL_PRESETS.map((presetLabel) => (
              <Button
                key={presetLabel}
                label={presetLabel}
                size="sm"
                variant={activeRegion.label === presetLabel ? "primary" : "secondary"}
                onClick={() => onChangeLabel(selectedRegion, presetLabel)}
              />
            ))}
          </HStack>

          <Grid columns={{ minWidth: 120, max: 2 }} gap={3}>
            <NumberInput
              label="X (%)"
              description={`${activePixels.x} px`}
              value={toPct(activeRegion.x)}
              onChange={(val) => onUpdateField(selectedRegion, "x", (Number(val) || 0) / 100)}
              min={0}
              max={toPct(1 - activeRegion.width)}
              step={0.5}
              units="%"
              width="100%"
            />
            <NumberInput
              label="Y (%)"
              description={`${activePixels.y} px`}
              value={toPct(activeRegion.y)}
              onChange={(val) => onUpdateField(selectedRegion, "y", (Number(val) || 0) / 100)}
              min={0}
              max={toPct(1 - activeRegion.height)}
              step={0.5}
              units="%"
              width="100%"
            />
            <NumberInput
              label="Width (%)"
              description={`${activePixels.width} px`}
              value={toPct(activeRegion.width)}
              onChange={(val) => onUpdateField(selectedRegion, "width", (Number(val) || 0) / 100)}
              min={toPct(minWidth)}
              max={toPct(1 - activeRegion.x)}
              step={0.5}
              units="%"
              width="100%"
            />
            <NumberInput
              label="Height (%)"
              description={`${activePixels.height} px`}
              value={toPct(activeRegion.height)}
              onChange={(val) => onUpdateField(selectedRegion, "height", (Number(val) || 0) / 100)}
              min={toPct(minHeight)}
              max={toPct(1 - activeRegion.y)}
              step={0.5}
              units="%"
              width="100%"
            />
          </Grid>

          <Text type="supporting" size="2xs" color="secondary">
            Tip: Select a rectangle on the video and press arrow keys to nudge (hold Shift for larger steps).
          </Text>
        </VStack>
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
