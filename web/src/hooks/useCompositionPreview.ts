"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { DualFocusCropSettings } from "@/lib/dualFocusSchema";
import { computeCompositionPlan } from "@/lib/dualFocusGeometry";

type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, metadata: unknown) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

type UseCompositionPreviewOptions = {
  videoRef: RefObject<HTMLVideoElement | null>;
  canvasRef: RefObject<HTMLCanvasElement | null>;
  videoSrc: string;
  settings: DualFocusCropSettings;
  settingsRef: RefObject<DualFocusCropSettings>;
  sourceWidth: number;
  sourceHeight: number;
  hasVideoFrame: boolean;
  onRenderError?: (msg: string) => void;
};

export function useCompositionPreview({
  videoRef,
  canvasRef,
  videoSrc,
  settings,
  settingsRef,
  sourceWidth,
  sourceHeight,
  hasVideoFrame,
  onRenderError,
}: UseCompositionPreviewOptions) {
  const isVisibleRef = useRef(true);
  const frameHandleRef = useRef<{ type: "rvfc" | "raf"; id: number } | null>(null);
  const resumePlaybackRef = useRef<(() => void) | null>(null);
  const sourceSizeRef = useRef({ width: sourceWidth, height: sourceHeight });

  useEffect(() => {
    sourceSizeRef.current = { width: sourceWidth, height: sourceHeight };
  }, [sourceWidth, sourceHeight]);

  const drawFrame = useCallback(() => {
    const canvas = canvasRef.current;
    const video = videoRef.current;
    if (!canvas) return;

    const currentSettings = settingsRef.current;
    const { width: sW, height: sH } = sourceSizeRef.current;
    const naturalW = video && video.videoWidth > 0 ? video.videoWidth : sW;
    const naturalH = video && video.videoHeight > 0 ? video.videoHeight : sH;

    const previewBaseW = 360;
    const previewBaseH = Math.max(
      240,
      Math.round(previewBaseW * (currentSettings.output.height / Math.max(1, currentSettings.output.width))),
    );
    const dpr = typeof window !== "undefined" ? Math.min(1.5, window.devicePixelRatio || 1) : 1;
    const targetW = Math.round(previewBaseW * dpr);
    const targetH = Math.round(previewBaseH * dpr);

    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const plan = computeCompositionPlan(currentSettings, naturalW, naturalH);
    const scaleX = targetW / plan.outW;
    const scaleY = targetH / plan.outH;

    ctx.save();
    ctx.fillStyle = plan.backgroundColor || "#000000";
    ctx.fillRect(0, 0, targetW, targetH);

    const videoReady = Boolean(video && video.readyState >= 2 && naturalW > 0 && naturalH > 0);
    if (!videoReady || !video) {
      // Placeholder panels before first frame decodes
      for (const panel of plan.panels) {
        const px = panel.panelRect.x * scaleX;
        const py = panel.panelRect.y * scaleY;
        const pw = panel.panelRect.width * scaleX;
        const ph = panel.panelRect.height * scaleY;
        ctx.fillStyle = panel.regionKey === "a" ? "rgba(6, 182, 212, 0.14)" : "rgba(245, 158, 11, 0.14)";
        ctx.fillRect(px, py, pw, ph);
        ctx.strokeStyle = panel.regionKey === "a" ? "#06b6d4" : "#f59e0b";
        ctx.lineWidth = 2;
        ctx.strokeRect(px + 1, py + 1, Math.max(0, pw - 2), Math.max(0, ph - 2));
      }
      ctx.restore();
      return;
    }

    try {
      if (
        plan.backgroundType === "blurred" &&
        !(currentSettings.composition.layout === "picture_in_picture" && currentSettings.output.fit === "cover")
      ) {
        ctx.save();
        if ("filter" in ctx) {
          ctx.filter = "blur(14px) brightness(0.88)";
        }
        const bgAspect = naturalW / naturalH;
        const canvasAspect = targetW / targetH;
        let bgW = targetW;
        let bgH = targetH;
        if (bgAspect > canvasAspect) {
          bgW = targetH * bgAspect;
        } else {
          bgH = targetW / bgAspect;
        }
        ctx.drawImage(video, (targetW - bgW) / 2, (targetH - bgH) / 2, bgW, bgH);
        ctx.restore();
      }

      const sortedPanels = [...plan.panels].sort((a, b) => a.zIndex - b.zIndex);
      for (const panel of sortedPanels) {
        const sc = panel.sourceCrop;
        const fp = panel.fitPlan;
        const clipX = panel.panelRect.x * scaleX;
        const clipY = panel.panelRect.y * scaleY;
        const clipW = panel.panelRect.width * scaleX;
        const clipH = panel.panelRect.height * scaleY;

        ctx.save();
        ctx.beginPath();
        ctx.rect(clipX, clipY, clipW, clipH);
        ctx.clip();

        if (currentSettings.output.fit === "cover") {
          const drawW = fp.scaledW * scaleX;
          const drawH = fp.scaledH * scaleY;
          const drawX = clipX + (clipW - drawW) / 2;
          const drawY = clipY + (clipH - drawH) / 2;
          ctx.drawImage(
            video,
            sc.x,
            sc.y,
            sc.width,
            sc.height,
            drawX,
            drawY,
            drawW,
            drawH,
          );
        } else {
          ctx.drawImage(
            video,
            sc.x,
            sc.y,
            sc.width,
            sc.height,
            fp.drawX * scaleX,
            fp.drawY * scaleY,
            fp.drawW * scaleX,
            fp.drawH * scaleY,
          );
        }
        ctx.restore();

        if (panel.borderWidth > 0) {
          const bw = Math.max(1, panel.borderWidth * scaleX);
          ctx.save();
          ctx.strokeStyle = panel.borderColor || "#262B38";
          ctx.lineWidth = bw;
          ctx.strokeRect(
            clipX + bw / 2,
            clipY + bw / 2,
            Math.max(0, clipW - bw),
            Math.max(0, clipH - bw),
          );
          ctx.restore();
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not render composition frame.";
      onRenderError?.(msg);
    } finally {
      ctx.restore();
    }
  }, [canvasRef, videoRef, settingsRef, onRenderError]);

  // Redraw immediately when settings or source frame readiness change
  useEffect(() => {
    const id = window.requestAnimationFrame(drawFrame);
    return () => window.cancelAnimationFrame(id);
  }, [drawFrame, settings, hasVideoFrame, sourceWidth, sourceHeight]);

  // Observe canvas visibility & tab focus to pause work when hidden and resume playback loop when restored
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      isVisibleRef.current = true;
      return;
    }
    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          isVisibleRef.current = entry ? entry.isIntersecting : true;
          if (isVisibleRef.current) {
            if (resumePlaybackRef.current) resumePlaybackRef.current();
            else drawFrame();
          }
        },
        { threshold: 0.05 },
      );
      observer.observe(canvas);
    }

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (resumePlaybackRef.current) resumePlaybackRef.current();
        else drawFrame();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      observer?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [canvasRef, videoSrc, drawFrame]);

  // Frame loop while video is playing, plus immediate + follow-up redraw on initial decode/seek
  useEffect(() => {
    const video = videoRef.current as VideoWithFrameCallback | null;
    if (!video || !videoSrc) return;

    let cancelled = false;
    let initRafId: number | null = null;
    let initRvfcId: number | null = null;

    const cancelInitialDraws = () => {
      if (initRafId !== null) {
        window.cancelAnimationFrame(initRafId);
        initRafId = null;
      }
      if (initRvfcId !== null && video.cancelVideoFrameCallback) {
        video.cancelVideoFrameCallback(initRvfcId);
        initRvfcId = null;
      }
    };

    const cancelScheduled = () => {
      const h = frameHandleRef.current;
      if (!h) return;
      if (h.type === "rvfc" && video.cancelVideoFrameCallback) {
        video.cancelVideoFrameCallback(h.id);
      } else if (h.type === "raf") {
        window.cancelAnimationFrame(h.id);
      }
      frameHandleRef.current = null;
    };

    const scheduleNext = () => {
      if (cancelled || video.paused || video.ended) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (!isVisibleRef.current) return;

      if (typeof video.requestVideoFrameCallback === "function") {
        const id = video.requestVideoFrameCallback(() => {
          frameHandleRef.current = null;
          if (cancelled) return;
          drawFrame();
          scheduleNext();
        });
        frameHandleRef.current = { type: "rvfc", id };
      } else {
        const id = window.requestAnimationFrame(() => {
          frameHandleRef.current = null;
          if (cancelled) return;
          drawFrame();
          scheduleNext();
        });
        frameHandleRef.current = { type: "raf", id };
      }
    };

    const scheduleInitialFrameDraw = () => {
      drawFrame();
      if (initRafId !== null) {
        window.cancelAnimationFrame(initRafId);
      }
      initRafId = window.requestAnimationFrame(() => {
        initRafId = null;
        if (!cancelled) drawFrame();
      });

      if (video.paused && !video.ended && typeof video.requestVideoFrameCallback === "function") {
        if (initRvfcId !== null && video.cancelVideoFrameCallback) {
          video.cancelVideoFrameCallback(initRvfcId);
        }
        initRvfcId = video.requestVideoFrameCallback(() => {
          initRvfcId = null;
          if (!cancelled) drawFrame();
        });
      }
    };

    const onImmediateFrame = () => drawFrame();
    const onPlay = () => {
      cancelInitialDraws();
      drawFrame();
      cancelScheduled();
      scheduleNext();
    };
    const onPauseOrEnd = () => {
      cancelScheduled();
      drawFrame();
    };

    resumePlaybackRef.current = () => {
      if (cancelled) return;
      drawFrame();
      if (
        !video.paused &&
        !video.ended &&
        isVisibleRef.current &&
        (typeof document === "undefined" || document.visibilityState !== "hidden")
      ) {
        cancelScheduled();
        scheduleNext();
      }
    };

    video.addEventListener("loadeddata", scheduleInitialFrameDraw);
    video.addEventListener("canplay", scheduleInitialFrameDraw);
    video.addEventListener("canplaythrough", scheduleInitialFrameDraw);
    video.addEventListener("seeked", scheduleInitialFrameDraw);
    video.addEventListener("timeupdate", onImmediateFrame);
    video.addEventListener("play", onPlay);
    video.addEventListener("pause", onPauseOrEnd);
    video.addEventListener("ended", onPauseOrEnd);

    if (video.readyState >= 2) {
      scheduleInitialFrameDraw();
    }
    if (!video.paused && !video.ended) {
      scheduleNext();
    }

    return () => {
      cancelled = true;
      resumePlaybackRef.current = null;
      cancelInitialDraws();
      cancelScheduled();
      video.removeEventListener("loadeddata", scheduleInitialFrameDraw);
      video.removeEventListener("canplay", scheduleInitialFrameDraw);
      video.removeEventListener("canplaythrough", scheduleInitialFrameDraw);
      video.removeEventListener("seeked", scheduleInitialFrameDraw);
      video.removeEventListener("timeupdate", onImmediateFrame);
      video.removeEventListener("play", onPlay);
      video.removeEventListener("pause", onPauseOrEnd);
      video.removeEventListener("ended", onPauseOrEnd);
    };
  }, [videoRef, videoSrc, drawFrame, hasVideoFrame]);

  return { redraw: drawFrame };
}
