"use client";

import type { PointerEvent as ReactPointerEvent, RefObject } from "react";
import { Banner } from "@astryxdesign/core/Banner";
import { Card } from "@astryxdesign/core/Card";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import { Stack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { CropRegionOverlay } from "@/components/DualFocusCrop/CropRegionOverlay";
import type { CropRegion, RegionKey } from "@/lib/dualFocusSchema";
import type { RenderedVideoBounds, ResizeHandle } from "@/lib/dualFocusGeometry";

type SourceVideoPreviewProps = {
  videoRef: RefObject<HTMLVideoElement | null>;
  containerRef: RefObject<HTMLDivElement | null>;
  videoSrc: string;
  regions: { a: CropRegion; b: CropRegion };
  selectedRegion: RegionKey;
  renderedBounds: RenderedVideoBounds;
  activeDragKey: RegionKey | null;
  isLoadingMetadata: boolean;
  loadError: string;
  onLoadedMetadata: () => void;
  onFrameReady: () => void;
  onVideoError: () => void;
  onTimeUpdate: () => void;
  onPlayStateChange: () => void;
  onSelectRegion: (key: RegionKey) => void;
  onMoveStart: (e: ReactPointerEvent<HTMLElement>, key: RegionKey) => void;
  onResizeStart: (e: ReactPointerEvent<HTMLElement>, key: RegionKey, handle: ResizeHandle) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerEnd: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyboardNudge: (
    key: RegionKey,
    arrowKey: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
    shiftKey: boolean,
  ) => void;
  onKeyboardResize: (
    key: RegionKey,
    handle: ResizeHandle,
    arrowKey: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
    shiftKey: boolean,
  ) => void;
};

export function SourceVideoPreview({
  videoRef,
  containerRef,
  videoSrc,
  regions,
  selectedRegion,
  renderedBounds,
  activeDragKey,
  isLoadingMetadata,
  loadError,
  onLoadedMetadata,
  onFrameReady,
  onVideoError,
  onTimeUpdate,
  onPlayStateChange,
  onSelectRegion,
  onMoveStart,
  onResizeStart,
  onPointerMove,
  onPointerEnd,
  onKeyboardNudge,
  onKeyboardResize,
}: SourceVideoPreviewProps) {
  return (
    <VStack gap={3}>
      {loadError ? <Banner status="error" title="Source preview error" description={loadError} /> : null}

      <Card padding={2} variant="muted" className="mx-auto w-full lg:max-w-[calc((100dvh-16rem)*16/9)]">
        <Stack
          ref={containerRef}
          className="relative aspect-video w-full rounded-lg bg-[var(--color-background-body)]"
        >
          <video
            key={videoSrc}
            ref={videoRef}
            src={videoSrc}
            playsInline
            preload="auto"
            onLoadedMetadata={onLoadedMetadata}
            onLoadedData={onFrameReady}
            onCanPlay={onFrameReady}
            onCanPlayThrough={onFrameReady}
            onSeeked={onFrameReady}
            onTimeUpdate={onTimeUpdate}
            onPlay={onPlayStateChange}
            onPause={onPlayStateChange}
            onEnded={onPlayStateChange}
            onError={onVideoError}
            className="h-full w-full overflow-hidden rounded-lg object-contain"
          />

          <CropRegionOverlay
            regions={regions}
            selectedRegion={selectedRegion}
            renderedBounds={renderedBounds}
            activeDragKey={activeDragKey}
            onSelectRegion={onSelectRegion}
            onMoveStart={onMoveStart}
            onResizeStart={onResizeStart}
            onPointerMove={onPointerMove}
            onPointerEnd={onPointerEnd}
            onKeyboardNudge={onKeyboardNudge}
            onKeyboardResize={onKeyboardResize}
          />

          {isLoadingMetadata ? (
            <Stack
              align="center"
              justify="center"
              padding={4}
              className="pointer-events-none absolute inset-0 rounded-lg bg-[var(--color-background-body)]/70"
            >
              <VStack gap={2} width={220} align="center">
                <ProgressBar label="Loading video metadata" isIndeterminate variant="accent" />
                <Text type="supporting" size="sm">
                  Loading source preview…
                </Text>
              </VStack>
            </Stack>
          ) : null}
        </Stack>
      </Card>
    </VStack>
  );
}
