import {
  DEFAULT_SOURCE_HEIGHT,
  DEFAULT_SOURCE_WIDTH,
  DEFAULT_SPLIT_RATIO,
  type CropRegion,
  type DualFocusCropSettings,
  type DualFocusFit,
  type RegionKey,
} from "./dualFocusSchema";

export type ResizeHandle = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

export type PixelRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type RenderedVideoBounds = {
  offsetX: number;
  offsetY: number;
  renderedW: number;
  renderedH: number;
};

export type PanelFitPlan = {
  cropW: number;
  cropH: number;
  panelW: number;
  panelH: number;
  scaledW: number;
  scaledH: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
  cropOffsetX: number;
  cropOffsetY: number;
};

export type CompositionPanelPlan = {
  regionKey: RegionKey;
  sourceCrop: PixelRect;
  panelRect: PixelRect;
  fitPlan: PanelFitPlan;
  zIndex: number;
  borderWidth: number;
  borderColor: string;
};

export type CompositionPlan = {
  srcW: number;
  srcH: number;
  outW: number;
  outH: number;
  backgroundType: "solid" | "blurred";
  backgroundColor: string;
  panels: CompositionPanelPlan[];
};

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (min > max) return min;
  return Math.max(min, Math.min(max, value));
}

export function roundToEven(value: number, minEven = 2, maxEven?: number): number {
  const base = Math.round(value);
  let even = base % 2 === 0 ? base : base - 1;
  if (even < minEven) even = minEven;
  if (maxEven !== undefined) {
    const safeMax = maxEven % 2 === 0 ? maxEven : maxEven - 1;
    even = Math.min(even, Math.max(minEven, safeMax));
  }
  return even;
}

/**
 * Compute rendered video rectangle inside a container using `object-fit: contain`.
 */
export function getRenderedVideoBounds(
  containerW: number,
  containerH: number,
  videoW: number,
  videoH: number,
): RenderedVideoBounds {
  const safeCW = Math.max(1, containerW);
  const safeCH = Math.max(1, containerH);
  const safeVW = videoW > 0 ? videoW : safeCW;
  const safeVH = videoH > 0 ? videoH : safeCH;

  const videoAspect = safeVW / safeVH;
  const containerAspect = safeCW / safeCH;

  if (videoAspect > containerAspect) {
    const renderedW = safeCW;
    const renderedH = safeCW / videoAspect;
    return {
      offsetX: 0,
      offsetY: (safeCH - renderedH) / 2,
      renderedW,
      renderedH,
    };
  }

  const renderedH = safeCH;
  const renderedW = safeCH * videoAspect;
  return {
    offsetX: (safeCW - renderedW) / 2,
    offsetY: 0,
    renderedW,
    renderedH,
  };
}

/**
 * Translate pointer coordinates inside a container into normalized [0, 1] coordinates
 * relative to the actual displayed video frame (accounting for letterboxing).
 */
export function pointerToNormalized(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number; width: number; height: number },
  videoW: number,
  videoH: number,
): { x: number; y: number } {
  const bounds = getRenderedVideoBounds(
    containerRect.width,
    containerRect.height,
    videoW,
    videoH,
  );
  const relX = clientX - containerRect.left - bounds.offsetX;
  const relY = clientY - containerRect.top - bounds.offsetY;
  return {
    x: clamp(relX / bounds.renderedW, 0, 1),
    y: clamp(relY / bounds.renderedH, 0, 1),
  };
}

/**
 * Move a crop region by normalized deltas (dx, dy) without shrinking it at boundaries.
 */
export function moveCropRegion(region: CropRegion, dx: number, dy: number): CropRegion {
  const maxX = Math.max(0, 1 - region.width);
  const maxY = Math.max(0, 1 - region.height);
  return {
    ...region,
    x: clamp(region.x + dx, 0, maxX),
    y: clamp(region.y + dy, 0, maxY),
  };
}

/**
 * Resize a crop region from any of the 8 edge/corner handles, keeping the opposite edge(s)
 * anchored and enforcing minimum size + [0, 1] boundary constraints.
 */
export function resizeCropRegion(
  region: CropRegion,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  minWidth: number,
  minHeight: number,
): CropRegion {
  const minW = clamp(minWidth, 0.01, 1);
  const minH = clamp(minHeight, 0.01, 1);

  let left = region.x;
  let top = region.y;
  let right = region.x + region.width;
  let bottom = region.y + region.height;

  if (handle.includes("w")) {
    left = clamp(left + dx, 0, right - minW);
  }
  if (handle.includes("e")) {
    right = clamp(right + dx, left + minW, 1);
  }
  if (handle.includes("n")) {
    top = clamp(top + dy, 0, bottom - minH);
  }
  if (handle.includes("s")) {
    bottom = clamp(bottom + dy, top + minH, 1);
  }

  const horizontal = handle.includes("w") || handle.includes("e");
  const vertical = handle.includes("n") || handle.includes("s");

  return {
    ...region,
    x: left,
    y: top,
    width: horizontal ? clamp(right - left, minW, 1 - left) : region.width,
    height: vertical ? clamp(bottom - top, minH, 1 - top) : region.height,
  };
}

export function nudgeCropRegion(
  region: CropRegion,
  key: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
  shiftKey: boolean,
): CropRegion {
  const step = shiftKey ? 0.03 : 0.005;
  switch (key) {
    case "ArrowLeft":
      return moveCropRegion(region, -step, 0);
    case "ArrowRight":
      return moveCropRegion(region, step, 0);
    case "ArrowUp":
      return moveCropRegion(region, 0, -step);
    case "ArrowDown":
      return moveCropRegion(region, 0, step);
  }
}

export function updateCropRegionField(
  region: CropRegion,
  field: "x" | "y" | "width" | "height",
  value: number,
  minWidth: number,
  minHeight: number,
): CropRegion {
  if (!Number.isFinite(value)) return region;
  const minW = clamp(minWidth, 0.01, 1);
  const minH = clamp(minHeight, 0.01, 1);

  if (field === "x") {
    const x = clamp(value, 0, 1 - region.width);
    return { ...region, x };
  }
  if (field === "y") {
    const y = clamp(value, 0, 1 - region.height);
    return { ...region, y };
  }
  if (field === "width") {
    const width = clamp(value, minW, 1 - region.x);
    return { ...region, width };
  }
  const height = clamp(value, minH, 1 - region.y);
  return { ...region, height };
}

/**
 * Convert a normalized crop rectangle into encoder-safe even pixel coordinates within [srcW, srcH].
 */
export function computeSourceCropPixels(
  region: Pick<CropRegion, "x" | "y" | "width" | "height">,
  srcW: number,
  srcH: number,
): PixelRect {
  const safeSrcW = Math.max(2, Math.round(srcW));
  const safeSrcH = Math.max(2, Math.round(srcH));
  const maxEvenW = safeSrcW - (safeSrcW % 2);
  const maxEvenH = safeSrcH - (safeSrcH % 2);

  const rawW = region.width * safeSrcW;
  const rawH = region.height * safeSrcH;
  const width = roundToEven(rawW, 2, maxEvenW);
  const height = roundToEven(rawH, 2, maxEvenH);

  const maxX = Math.max(0, maxEvenW - width);
  const maxY = Math.max(0, maxEvenH - height);
  const x = roundToEven(region.x * safeSrcW, 0, maxX);
  const y = roundToEven(region.y * safeSrcH, 0, maxY);

  return { x, y, width, height };
}

/**
 * Compute uniform scaling and placement inside a target output panel for `cover` or `contain`.
 * Shared between browser canvas preview and Python FFmpeg filtergraph generation.
 */
export function computePanelFit(
  cropW: number,
  cropH: number,
  panelX: number,
  panelY: number,
  panelW: number,
  panelH: number,
  fit: DualFocusFit,
): PanelFitPlan {
  const safeCropW = Math.max(2, cropW);
  const safeCropH = Math.max(2, cropH);
  const safePanelW = Math.max(2, panelW);
  const safePanelH = Math.max(2, panelH);

  if (fit === "contain") {
    const scale = Math.min(safePanelW / safeCropW, safePanelH / safeCropH);
    const scaledW = Math.max(2, Math.min(safePanelW, roundToEven(safeCropW * scale, 2, safePanelW)));
    const scaledH = Math.max(2, Math.min(safePanelH, roundToEven(safeCropH * scale, 2, safePanelH)));
    const offsetX = Math.floor((safePanelW - scaledW) / 2);
    const offsetY = Math.floor((safePanelH - scaledH) / 2);

    return {
      cropW: safeCropW,
      cropH: safeCropH,
      panelW: safePanelW,
      panelH: safePanelH,
      scaledW,
      scaledH,
      drawX: panelX + offsetX,
      drawY: panelY + offsetY,
      drawW: scaledW,
      drawH: scaledH,
      cropOffsetX: 0,
      cropOffsetY: 0,
    };
  }

  // "cover": scale up uniformly to cover full panel, center-crop excess
  const scale = Math.max(safePanelW / safeCropW, safePanelH / safeCropH);
  let scaledW = Math.max(safePanelW, Math.ceil(safeCropW * scale));
  let scaledH = Math.max(safePanelH, Math.ceil(safeCropH * scale));
  if (scaledW % 2 !== 0) scaledW += 1;
  if (scaledH % 2 !== 0) scaledH += 1;

  const cropOffsetX = Math.max(0, Math.floor((scaledW - safePanelW) / 2));
  const cropOffsetY = Math.max(0, Math.floor((scaledH - safePanelH) / 2));

  return {
    cropW: safeCropW,
    cropH: safeCropH,
    panelW: safePanelW,
    panelH: safePanelH,
    scaledW,
    scaledH,
    drawX: panelX,
    drawY: panelY,
    drawW: safePanelW,
    drawH: safePanelH,
    cropOffsetX,
    cropOffsetY,
  };
}

/**
 * Compute full composition geometry plan for Stacked, Picture-in-Picture, and Equal Split layouts.
 */
export function computeCompositionPlan(
  settings: DualFocusCropSettings,
  sourceWidth = DEFAULT_SOURCE_WIDTH,
  sourceHeight = DEFAULT_SOURCE_HEIGHT,
): CompositionPlan {
  const srcW = Math.max(2, Math.round(sourceWidth));
  const srcH = Math.max(2, Math.round(sourceHeight));
  const outW = roundToEven(settings.output.width, 2);
  const outH = roundToEven(settings.output.height, 2);
  const fit = settings.output.fit;

  const primaryKey = settings.composition.primaryRegion;
  const secondaryKey: RegionKey = primaryKey === "a" ? "b" : "a";

  const cropA = computeSourceCropPixels(settings.regions.a, srcW, srcH);
  const cropB = computeSourceCropPixels(settings.regions.b, srcW, srcH);
  const crops: Record<RegionKey, PixelRect> = { a: cropA, b: cropB };

  const panels: CompositionPanelPlan[] = [];

  if (settings.composition.layout === "picture_in_picture") {
    const mainCrop = crops[primaryKey];
    const overlayCrop = crops[secondaryKey];

    const mainRect: PixelRect = { x: 0, y: 0, width: outW, height: outH };
    panels.push({
      regionKey: primaryKey,
      sourceCrop: mainCrop,
      panelRect: mainRect,
      fitPlan: computePanelFit(mainCrop.width, mainCrop.height, 0, 0, outW, outH, fit),
      zIndex: 1,
      borderWidth: 0,
      borderColor: "",
    });

    const pipScale = clamp(settings.composition.pictureInPicture.scale, 0.15, 0.6);
    const pipW = roundToEven(outW * pipScale, 2, outW - 16);
    const cropAspect = overlayCrop.width / Math.max(1, overlayCrop.height);
    const minPipH = Math.max(48, Math.round(pipW * 0.45));
    const maxPipH = Math.max(minPipH, Math.round(outH * 0.42));
    const rawPipH = clamp(Math.round(pipW / cropAspect), minPipH, maxPipH);
    const pipH = roundToEven(rawPipH, 2, maxPipH);

    const margin = roundToEven(outW * 0.035, 8);
    const pos = settings.composition.pictureInPicture.position;
    const pipX = pos.endsWith("right") ? Math.max(0, outW - pipW - margin) : margin;
    const pipY = pos.startsWith("bottom") ? Math.max(0, outH - pipH - margin) : margin;

    const pipRect: PixelRect = { x: pipX, y: pipY, width: pipW, height: pipH };
    panels.push({
      regionKey: secondaryKey,
      sourceCrop: overlayCrop,
      panelRect: pipRect,
      fitPlan: computePanelFit(overlayCrop.width, overlayCrop.height, pipX, pipY, pipW, pipH, fit),
      zIndex: 2,
      borderWidth: 2,
      borderColor: "#262B38",
    });
  } else {
    const maxGap = Math.floor(outH * 0.25);
    const safeGap = roundToEven(clamp(settings.composition.gap, 0, maxGap), 0, maxGap);
    const usableH = Math.max(4, outH - safeGap);

    let topH: number;
    let botH: number;

    if (settings.composition.layout === "equal_split") {
      topH = roundToEven(Math.floor(usableH / 2), 2, usableH - 2);
      botH = topH;
    } else {
      const ratio = clamp(settings.composition.splitRatio ?? DEFAULT_SPLIT_RATIO, 0.2, 0.8);
      topH = roundToEven(usableH * ratio, 2, usableH - 2);
      botH = Math.max(2, usableH - topH);
      if (botH % 2 !== 0) botH = Math.max(2, botH - 1);
    }

    const botY = Math.max(topH, outH - botH);
    const topCrop = crops[primaryKey];
    const botCrop = crops[secondaryKey];

    panels.push({
      regionKey: primaryKey,
      sourceCrop: topCrop,
      panelRect: { x: 0, y: 0, width: outW, height: topH },
      fitPlan: computePanelFit(topCrop.width, topCrop.height, 0, 0, outW, topH, fit),
      zIndex: 1,
      borderWidth: 0,
      borderColor: "",
    });

    panels.push({
      regionKey: secondaryKey,
      sourceCrop: botCrop,
      panelRect: { x: 0, y: botY, width: outW, height: botH },
      fitPlan: computePanelFit(botCrop.width, botCrop.height, 0, botY, outW, botH, fit),
      zIndex: 2,
      borderWidth: 0,
      borderColor: "",
    });
  }

  return {
    srcW,
    srcH,
    outW,
    outH,
    backgroundType: settings.composition.background.type,
    backgroundColor: settings.composition.background.color,
    panels,
  };
}
