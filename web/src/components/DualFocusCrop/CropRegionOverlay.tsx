"use client";

import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { HStack, Stack } from "@astryxdesign/core/Stack";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Text } from "@astryxdesign/core/Text";
import { CropRegionHandles } from "@/components/DualFocusCrop/CropRegionHandles";
import type { CropRegion, RegionKey } from "@/lib/dualFocusSchema";
import type { RenderedVideoBounds, ResizeHandle } from "@/lib/dualFocusGeometry";

type CropRegionOverlayProps = {
  regions: { a: CropRegion; b: CropRegion };
  selectedRegion: RegionKey;
  renderedBounds: RenderedVideoBounds;
  activeDragKey: RegionKey | null;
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

const REGION_STYLES: Record<
  RegionKey,
  {
    tag: string;
    borderColor: string;
    borderStyle: "solid" | "dashed";
    fillTint: string;
    dotVariant: "accent" | "warning";
  }
> = {
  a: {
    tag: "A",
    borderColor: "var(--color-info)",
    borderStyle: "solid",
    fillTint: "var(--color-info-muted)",
    dotVariant: "accent",
  },
  b: {
    tag: "B",
    borderColor: "var(--color-warning)",
    borderStyle: "dashed",
    fillTint: "var(--color-warning-muted)",
    dotVariant: "warning",
  },
};

export function CropRegionOverlay({
  regions,
  selectedRegion,
  renderedBounds,
  activeDragKey,
  onSelectRegion,
  onMoveStart,
  onResizeStart,
  onPointerMove,
  onPointerEnd,
  onKeyboardNudge,
  onKeyboardResize,
}: CropRegionOverlayProps) {
  if (renderedBounds.renderedW <= 0 || renderedBounds.renderedH <= 0) {
    return null;
  }

  const orderedKeys: RegionKey[] = selectedRegion === "a" ? ["b", "a"] : ["a", "b"];

  return (
    <Stack
      aria-label="Source video crop overlay"
      className="pointer-events-none absolute isolate z-0"
      style={{
        left: `${renderedBounds.offsetX}px`,
        top: `${renderedBounds.offsetY}px`,
        width: `${renderedBounds.renderedW}px`,
        height: `${renderedBounds.renderedH}px`,
        isolation: "isolate",
        zIndex: 0,
      }}
    >
      {orderedKeys.map((key) => {
        const region = regions[key];
        const isSelected = selectedRegion === key;
        const isDragging = activeDragKey === key;
        const theme = REGION_STYLES[key];

        const handleKeyDown = (e: KeyboardEvent<HTMLElement>) => {
          if (
            e.key === "ArrowLeft" ||
            e.key === "ArrowRight" ||
            e.key === "ArrowUp" ||
            e.key === "ArrowDown"
          ) {
            e.preventDefault();
            onKeyboardNudge(key, e.key, e.shiftKey);
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onSelectRegion(key);
          }
        };

        return (
          <Stack
            key={key}
            role="button"
            tabIndex={0}
            aria-label={`Crop region ${theme.tag}: ${region.label}. Use arrow keys to move, Shift plus arrow keys for larger steps.`}
            aria-pressed={isSelected}
            data-region-key={key}
            className="pointer-events-auto absolute select-none cursor-move focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)]"
            style={{
              left: `${region.x * 100}%`,
              top: `${region.y * 100}%`,
              width: `${region.width * 100}%`,
              height: `${region.height * 100}%`,
              borderWidth: isSelected ? "2px" : "1.5px",
              borderStyle: theme.borderStyle,
              borderColor: theme.borderColor,
              backgroundColor: isSelected || isDragging ? theme.fillTint : "transparent",
              opacity: isSelected ? 1 : 0.85,
              zIndex: isSelected ? 15 : 10,
              touchAction: "none",
            }}
            onPointerDown={(e: ReactPointerEvent<HTMLElement>) => onMoveStart(e, key)}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerEnd}
            onPointerCancel={onPointerEnd}
            onFocus={() => onSelectRegion(key)}
            onKeyDown={handleKeyDown}
          >
            <HStack
              gap={1}
              align="center"
              paddingInline={1.5}
              paddingBlock={0.5}
              className="pointer-events-none absolute left-1 top-1 rounded-xs bg-[var(--color-background-body)]/90"
              style={{ border: `1px solid ${theme.borderColor}` }}
            >
              <StatusDot variant={theme.dotVariant} label={`Region ${theme.tag}`} />
              <Text type="code" size="2xs" weight="bold">
                {theme.tag} · {region.label}
              </Text>
            </HStack>

            {isSelected ? (
              <CropRegionHandles
                regionLabel={`${theme.tag} (${region.label})`}
                accentVar={theme.borderColor}
                onResizeStart={(e, handle) => onResizeStart(e, key, handle)}
                onPointerMove={onPointerMove}
                onPointerEnd={onPointerEnd}
                onKeyboardResize={(handle, arrowKey, shiftKey) =>
                  onKeyboardResize(key, handle, arrowKey, shiftKey)
                }
              />
            ) : null}
          </Stack>
        );
      })}
    </Stack>
  );
}
