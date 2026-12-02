"use client";

import type { RefObject } from "react";
import { AspectRatio } from "@astryxdesign/core/AspectRatio";
import { Banner } from "@astryxdesign/core/Banner";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, Stack, VStack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { SparklesGlyph } from "@/components/StudioIcons";
import type { DualFocusCropSettings } from "@/lib/dualFocusSchema";

const LAYOUT_LABELS: Record<DualFocusCropSettings["composition"]["layout"], string> = {
  stacked: "Stacked",
  picture_in_picture: "Picture-in-Picture",
  equal_split: "Equal Split",
};

type CompositionPreviewProps = {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  settings: DualFocusCropSettings;
  hasVideoFrame: boolean;
  previewError: string;
  maxPreviewWidth?: number;
};

export function CompositionPreview({
  canvasRef,
  settings,
  hasVideoFrame,
  previewError,
  maxPreviewWidth = 250,
}: CompositionPreviewProps) {
  const ratio = settings.output.width / Math.max(1, settings.output.height);

  return (
    <Card padding={4} variant="default" elevation="low">
      <VStack gap={3}>
        <HStack justify="between" align="center" wrap="wrap" gap={2}>
          <HStack gap={2} align="center">
            <Icon icon={SparklesGlyph} size="sm" color="accent" />
            <Text type="label" color="accent">
              LIVE 9:16 OUTPUT PREVIEW
            </Text>
          </HStack>

          <HStack gap={1.5} align="center">
            <StatusDot
              variant={hasVideoFrame ? "success" : "neutral"}
              isPulsing={hasVideoFrame}
              label={hasVideoFrame ? "Live canvas active" : "Waiting for video frame"}
            />
            <Text type="code" size="2xs" color="secondary" hasTabularNumbers>
              {settings.output.width} × {settings.output.height}
            </Text>
          </HStack>
        </HStack>

        {previewError ? (
          <Banner status="warning" title="Preview notice" description={previewError} />
        ) : null}

        <Stack align="center" justify="center" width="100%">
          <Stack width="100%" maxWidth={maxPreviewWidth}>
            <AspectRatio ratio={ratio}>
              <Card padding={0} variant="muted" width="100%" height="100%" className="overflow-hidden">
                <canvas
                  ref={canvasRef}
                  aria-label={`Real-time ${settings.output.width} by ${settings.output.height} ${LAYOUT_LABELS[settings.composition.layout]} composition preview`}
                  className="h-full w-full block"
                />
              </Card>
            </AspectRatio>
          </Stack>
        </Stack>

        <HStack justify="between" align="center" wrap="wrap" gap={2}>
          <Text type="supporting" size="2xs" color="secondary">
            Layout: {LAYOUT_LABELS[settings.composition.layout]} · Fit: {settings.output.fit}
          </Text>
          <Text type="supporting" size="2xs" color="secondary">
            {settings.composition.primaryRegion === "a" ? "Primary: A" : "Primary: B"}
          </Text>
        </HStack>
      </VStack>
    </Card>
  );
}
