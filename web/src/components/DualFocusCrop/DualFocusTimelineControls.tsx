"use client";

import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { Slider } from "@astryxdesign/core/Slider";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { PlayGlyph } from "@/components/StudioIcons";

function formatPreciseTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00.0";
  const mins = Math.floor(seconds / 60);
  const rem = (seconds % 60).toFixed(1).padStart(4, "0");
  return `${mins}:${rem}`;
}

type DualFocusTimelineControlsProps = {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  isMuted: boolean;
  disabled: boolean;
  onTogglePlay: () => void;
  onSeek: (timeSeconds: number) => void;
  onStep: (deltaSeconds: number) => void;
  onToggleMute: () => void;
};

export function DualFocusTimelineControls({
  currentTime,
  duration,
  isPlaying,
  isMuted,
  disabled,
  onTogglePlay,
  onSeek,
  onStep,
  onToggleMute,
}: DualFocusTimelineControlsProps) {
  const maxDur = duration > 0 ? duration : 0.1;

  return (
    <Card padding={4} variant="default">
      <VStack gap={3}>
        <HStack justify="between" align="center" wrap="wrap" gap={2}>
          <HStack gap={2} align="center" wrap="wrap">
            <Button
              label={isPlaying ? "Pause" : "Play"}
              variant="primary"
              size="sm"
              isDisabled={disabled}
              icon={isPlaying ? undefined : <Icon icon={PlayGlyph} size="xsm" />}
              onClick={onTogglePlay}
            />
            <Button
              label="-5s"
              variant="secondary"
              size="sm"
              isDisabled={disabled}
              onClick={() => onStep(-5)}
            />
            <Button
              label="+5s"
              variant="secondary"
              size="sm"
              isDisabled={disabled}
              onClick={() => onStep(5)}
            />
            <Button
              label={isMuted ? "Unmute" : "Mute"}
              variant="ghost"
              size="sm"
              isDisabled={disabled}
              onClick={onToggleMute}
            />
          </HStack>

          <HStack gap={2} align="center">
            <Text type="code" size="sm" hasTabularNumbers>
              {formatPreciseTimecode(currentTime)} / {formatPreciseTimecode(duration)}
            </Text>
          </HStack>
        </HStack>

        <Slider
          label="Source timeline scrubber"
          isLabelHidden
          value={Math.min(currentTime, maxDur)}
          min={0}
          max={maxDur}
          step={0.05}
          isDisabled={disabled || duration <= 0}
          valueDisplay="none"
          width="100%"
          formatValue={(v) => formatPreciseTimecode(v)}
          onChange={onSeek}
        />

        <HStack justify="between" align="center" wrap="wrap" gap={2}>
          <HStack gap={1.5} align="center">
            <StatusDot variant="neutral" label="Static crop regions" />
            <Text type="supporting" size="2xs" color="secondary">
              Static regions — applied for entire clip
            </Text>
          </HStack>
          <HStack gap={1.5} align="center">
            <Text type="supporting" size="2xs" color="secondary">
              Selected regions:
            </Text>
            <Badge label={2} variant="info" />
          </HStack>
        </HStack>
      </VStack>
    </Card>
  );
}
