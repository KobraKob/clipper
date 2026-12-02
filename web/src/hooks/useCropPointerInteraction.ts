"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { CropRegion, RegionKey } from "@/lib/dualFocusSchema";
import {
  getRenderedVideoBounds,
  moveCropRegion,
  resizeCropRegion,
  type RenderedVideoBounds,
  type ResizeHandle,
} from "@/lib/dualFocusGeometry";

type DragSession = {
  regionKey: RegionKey;
  mode: "move" | "resize";
  handle?: ResizeHandle;
  startClientX: number;
  startClientY: number;
  startRegion: CropRegion;
  bounds: RenderedVideoBounds;
  pointerId: number;
  captureEl: HTMLElement;
};

type UseCropPointerInteractionOptions = {
  containerRef: RefObject<HTMLElement | null>;
  videoWidth: number;
  videoHeight: number;
  minWidth: number;
  minHeight: number;
  onSelectRegion: (key: RegionKey) => void;
  onBeginGesture: () => void;
  onUpdateRegion: (key: RegionKey, next: CropRegion) => void;
  onEndGesture: () => void;
};

export function useCropPointerInteraction({
  containerRef,
  videoWidth,
  videoHeight,
  minWidth,
  minHeight,
  onSelectRegion,
  onBeginGesture,
  onUpdateRegion,
  onEndGesture,
}: UseCropPointerInteractionOptions) {
  const [renderedBounds, setRenderedBounds] = useState<RenderedVideoBounds>({
    offsetX: 0,
    offsetY: 0,
    renderedW: 0,
    renderedH: 0,
  });
  const [activeDragKey, setActiveDragKey] = useState<RegionKey | null>(null);

  const sessionRef = useRef<DragSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const pendingCoordsRef = useRef<{ clientX: number; clientY: number } | null>(null);

  const measure = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const next = getRenderedVideoBounds(rect.width, rect.height, videoWidth, videoHeight);
    setRenderedBounds((prev) =>
      Math.abs(prev.offsetX - next.offsetX) < 0.5 &&
      Math.abs(prev.offsetY - next.offsetY) < 0.5 &&
      Math.abs(prev.renderedW - next.renderedW) < 0.5 &&
      Math.abs(prev.renderedH - next.renderedH) < 0.5
        ? prev
        : next,
    );
  }, [containerRef, videoWidth, videoHeight]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rafId = window.requestAnimationFrame(measure);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => measure());
      observer.observe(el);
    }
    window.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [containerRef, measure]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
      }
    };
  }, []);

  const applyPointerDelta = useCallback(
    (clientX: number, clientY: number) => {
      const sess = sessionRef.current;
      if (!sess || sess.bounds.renderedW <= 0 || sess.bounds.renderedH <= 0) return;
      const dx = (clientX - sess.startClientX) / sess.bounds.renderedW;
      const dy = (clientY - sess.startClientY) / sess.bounds.renderedH;

      const updated =
        sess.mode === "move"
          ? moveCropRegion(sess.startRegion, dx, dy)
          : resizeCropRegion(
              sess.startRegion,
              sess.handle ?? "se",
              dx,
              dy,
              minWidth,
              minHeight,
            );
      onUpdateRegion(sess.regionKey, updated);
    },
    [minWidth, minHeight, onUpdateRegion],
  );

  const startDrag = useCallback(
    (
      e: ReactPointerEvent<HTMLElement>,
      regionKey: RegionKey,
      region: CropRegion,
      mode: "move" | "resize",
      handle?: ResizeHandle,
    ) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      e.preventDefault();
      e.stopPropagation();

      const containerEl = containerRef.current;
      if (!containerEl) return;
      const rect = containerEl.getBoundingClientRect();
      const bounds = getRenderedVideoBounds(rect.width, rect.height, videoWidth, videoHeight);
      setRenderedBounds(bounds);

      onSelectRegion(regionKey);
      onBeginGesture();

      const captureEl = e.currentTarget;
      try {
        captureEl.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic test events may not have active pointer capture
      }

      sessionRef.current = {
        regionKey,
        mode,
        handle,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startRegion: { ...region },
        bounds,
        pointerId: e.pointerId,
        captureEl,
      };
      setActiveDragKey(regionKey);
    },
    [containerRef, videoWidth, videoHeight, onSelectRegion, onBeginGesture],
  );

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const sess = sessionRef.current;
      if (!sess || e.pointerId !== sess.pointerId) return;
      e.preventDefault();
      pendingCoordsRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(() => {
          rafRef.current = null;
          const pending = pendingCoordsRef.current;
          pendingCoordsRef.current = null;
          if (pending) {
            applyPointerDelta(pending.clientX, pending.clientY);
          }
        });
      }
    },
    [applyPointerDelta],
  );

  const finishDrag = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const sess = sessionRef.current;
      if (!sess || e.pointerId !== sess.pointerId) return;
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      pendingCoordsRef.current = null;
      applyPointerDelta(e.clientX, e.clientY);
      try {
        if (sess.captureEl.hasPointerCapture?.(e.pointerId)) {
          sess.captureEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore release errors
      }
      sessionRef.current = null;
      setActiveDragKey(null);
      onEndGesture();
    },
    [applyPointerDelta, onEndGesture],
  );

  return {
    renderedBounds,
    activeDragKey,
    remeasureBounds: measure,
    startDrag,
    handlePointerMove,
    finishDrag,
  };
}
