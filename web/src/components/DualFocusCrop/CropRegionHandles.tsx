"use client";

import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { ResizeHandle } from "@/lib/dualFocusGeometry";

const HANDLES: {
  id: ResizeHandle;
  label: string;
  positionClass: string;
  cursorClass: string;
}[] = [
  { id: "nw", label: "top-left corner", positionClass: "-left-1.5 -top-1.5", cursorClass: "cursor-nwse-resize" },
  { id: "n", label: "top edge", positionClass: "left-1/2 -top-1.5 -translate-x-1/2", cursorClass: "cursor-ns-resize" },
  { id: "ne", label: "top-right corner", positionClass: "-right-1.5 -top-1.5", cursorClass: "cursor-nesw-resize" },
  { id: "e", label: "right edge", positionClass: "-right-1.5 top-1/2 -translate-y-1/2", cursorClass: "cursor-ew-resize" },
  { id: "se", label: "bottom-right corner", positionClass: "-bottom-1.5 -right-1.5", cursorClass: "cursor-nwse-resize" },
  { id: "s", label: "bottom edge", positionClass: "-bottom-1.5 left-1/2 -translate-x-1/2", cursorClass: "cursor-ns-resize" },
  { id: "sw", label: "bottom-left corner", positionClass: "-bottom-1.5 -left-1.5", cursorClass: "cursor-nesw-resize" },
  { id: "w", label: "left edge", positionClass: "-left-1.5 top-1/2 -translate-y-1/2", cursorClass: "cursor-ew-resize" },
];

type CropRegionHandlesProps = {
  regionLabel: string;
  accentVar: string;
  onResizeStart: (e: ReactPointerEvent<HTMLElement>, handle: ResizeHandle) => void;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerEnd: (e: ReactPointerEvent<HTMLElement>) => void;
  onKeyboardResize: (handle: ResizeHandle, key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", shiftKey: boolean) => void;
};

export function CropRegionHandles({
  regionLabel,
  accentVar,
  onResizeStart,
  onPointerMove,
  onPointerEnd,
  onKeyboardResize,
}: CropRegionHandlesProps) {
  function handleKeyDown(e: KeyboardEvent<HTMLElement>, handle: ResizeHandle) {
    if (
      e.key === "ArrowLeft" ||
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "ArrowDown"
    ) {
      e.preventDefault();
      e.stopPropagation();
      onKeyboardResize(handle, e.key, e.shiftKey);
    }
  }

  return (
    <>
      {HANDLES.map((h) => (
        <button
          key={h.id}
          type="button"
          aria-label={`Resize ${regionLabel} ${h.label}`}
          className={`absolute z-20 h-3.5 w-3.5 rounded-xs border border-[var(--color-background-body)] shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] ${h.positionClass} ${h.cursorClass}`}
          style={{
            backgroundColor: accentVar,
            touchAction: "none",
          }}
          onPointerDown={(e: ReactPointerEvent<HTMLElement>) => onResizeStart(e, h.id)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onKeyDown={(e: KeyboardEvent<HTMLElement>) => handleKeyDown(e, h.id)}
        />
      ))}
    </>
  );
}
