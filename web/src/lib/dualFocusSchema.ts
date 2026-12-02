export type RegionKey = "a" | "b";
export type DualFocusLayout = "stacked" | "picture_in_picture" | "equal_split";
export type DualFocusFit = "cover" | "contain";
export type DualFocusPipPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right";
export type DualFocusBackgroundType = "solid" | "blurred";

export type CropRegion = {
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type DualFocusSourceMeta = {
  width: number;
  height: number;
  duration: number;
};

export type DualFocusComposition = {
  layout: DualFocusLayout;
  primaryRegion: RegionKey;
  gap: number;
  splitRatio: number;
  background: {
    type: DualFocusBackgroundType;
    color: string;
  };
  pictureInPicture: {
    scale: number;
    position: DualFocusPipPosition;
  };
};

export type DualFocusOutput = {
  width: number;
  height: number;
  fit: DualFocusFit;
};

export type DualFocusTrim = {
  start: number;
  end: number;
};

export type DualFocusCropSettings = {
  version: 1;
  source?: DualFocusSourceMeta;
  regions: {
    a: CropRegion;
    b: CropRegion;
  };
  composition: DualFocusComposition;
  output: DualFocusOutput;
  trim?: DualFocusTrim;
};

export const DUAL_FOCUS_VERSION = 1 as const;
export const DEFAULT_SOURCE_WIDTH = 1920;
export const DEFAULT_SOURCE_HEIGHT = 1080;
export const MIN_OUTPUT_WIDTH = 240;
export const MAX_OUTPUT_WIDTH = 2160;
export const MIN_OUTPUT_HEIGHT = 240;
export const MAX_OUTPUT_HEIGHT = 3840;
export const MIN_GAP_PX = 0;
export const MAX_GAP_PX = 240;
export const MIN_PIP_SCALE = 0.15;
export const MAX_PIP_SCALE = 0.6;
export const MIN_SPLIT_RATIO = 0.2;
export const MAX_SPLIT_RATIO = 0.8;
export const DEFAULT_SPLIT_RATIO = 0.38;

export const DUAL_FOCUS_LAYOUTS: readonly DualFocusLayout[] = [
  "stacked",
  "picture_in_picture",
  "equal_split",
] as const;

export const DUAL_FOCUS_FITS: readonly DualFocusFit[] = ["cover", "contain"] as const;

export const DUAL_FOCUS_PIP_POSITIONS: readonly DualFocusPipPosition[] = [
  "top-left",
  "top-right",
  "bottom-left",
  "bottom-right",
] as const;

export const DUAL_FOCUS_BACKGROUND_TYPES: readonly DualFocusBackgroundType[] = [
  "solid",
  "blurred",
] as const;

export const OUTPUT_PRESETS: readonly { id: string; label: string; width: number; height: number }[] = [
  { id: "1080x1920", label: "1080 × 1920 (Full HD 9:16)", width: 1080, height: 1920 },
  { id: "720x1280", label: "720 × 1280 (HD 9:16)", width: 720, height: 1280 },
  { id: "540x960", label: "540 × 960 (Fast 9:16)", width: 540, height: 960 },
] as const;

export const REGION_LABEL_PRESETS: readonly string[] = [
  "Focus 1",
  "Focus 2",
  "Facecam",
  "Gameplay",
  "Speaker",
  "Slides",
] as const;

export const BACKGROUND_COLOR_PRESETS: readonly { label: string; color: string }[] = [
  { label: "Black", color: "#000000" },
  { label: "Charcoal", color: "#090909" },
  { label: "Slate", color: "#141824" },
  { label: "Navy", color: "#0F172A" },
] as const;

export const DEFAULT_DUAL_FOCUS_SETTINGS: DualFocusCropSettings = {
  version: 1,
  regions: {
    a: {
      label: "Focus 1",
      x: 0.05,
      y: 0.06,
      width: 0.3,
      height: 0.34,
    },
    b: {
      label: "Focus 2",
      x: 0.2,
      y: 0.34,
      width: 0.74,
      height: 0.6,
    },
  },
  composition: {
    layout: "stacked",
    primaryRegion: "a",
    gap: 12,
    splitRatio: DEFAULT_SPLIT_RATIO,
    background: {
      type: "solid",
      color: "#000000",
    },
    pictureInPicture: {
      scale: 0.32,
      position: "top-right",
    },
  },
  output: {
    width: 1080,
    height: 1920,
    fit: "cover",
  },
};

export type ArrangementPreset = {
  id: string;
  label: string;
  description: string;
  regions: {
    a: Pick<CropRegion, "x" | "y" | "width" | "height">;
    b: Pick<CropRegion, "x" | "y" | "width" | "height">;
  };
  layout?: DualFocusLayout;
};

export const DUAL_FOCUS_ARRANGEMENT_PRESETS: readonly ArrangementPreset[] = [
  {
    id: "default",
    label: "Default focus",
    description: "Compact upper-left Focus 1 + wide Focus 2 frame",
    regions: {
      a: { x: 0.05, y: 0.06, width: 0.3, height: 0.34 },
      b: { x: 0.2, y: 0.34, width: 0.74, height: 0.6 },
    },
  },
  {
    id: "stream-corner",
    label: "Livestream corner",
    description: "Suggested top-left cam + centered main action",
    regions: {
      a: { x: 0.03, y: 0.04, width: 0.26, height: 0.3 },
      b: { x: 0.14, y: 0.12, width: 0.72, height: 0.8 },
    },
  },
  {
    id: "two-column",
    label: "Left + right",
    description: "Two balanced left/right subjects for interviews or co-op",
    regions: {
      a: { x: 0.04, y: 0.12, width: 0.42, height: 0.76 },
      b: { x: 0.54, y: 0.12, width: 0.42, height: 0.76 },
    },
    layout: "equal_split",
  },
];

export function cloneDualFocusSettings(settings: DualFocusCropSettings): DualFocusCropSettings {
  return {
    version: 1,
    ...(settings.source ? { source: { ...settings.source } } : {}),
    regions: {
      a: { ...settings.regions.a },
      b: { ...settings.regions.b },
    },
    composition: {
      layout: settings.composition.layout,
      primaryRegion: settings.composition.primaryRegion,
      gap: settings.composition.gap,
      splitRatio: settings.composition.splitRatio,
      background: { ...settings.composition.background },
      pictureInPicture: { ...settings.composition.pictureInPicture },
    },
    output: { ...settings.output },
    ...(settings.trim ? { trim: { ...settings.trim } } : {}),
  };
}

/**
 * Derive minimum normalized crop dimensions from source resolution so tiny rectangles
 * cannot produce unusable output while still supporting low-resolution clips.
 */
export function computeMinNormalizedCropSize(
  sourceWidth = DEFAULT_SOURCE_WIDTH,
  sourceHeight = DEFAULT_SOURCE_HEIGHT,
): { minWidth: number; minHeight: number; minPixelsW: number; minPixelsH: number } {
  const safeW = Number.isFinite(sourceWidth) && sourceWidth >= 2 ? Math.round(sourceWidth) : DEFAULT_SOURCE_WIDTH;
  const safeH = Number.isFinite(sourceHeight) && sourceHeight >= 2 ? Math.round(sourceHeight) : DEFAULT_SOURCE_HEIGHT;

  const minPxForSide = (side: number): number => {
    if (side < 32) {
      return Math.max(2, Math.floor(side * 0.25));
    }
    return Math.min(Math.max(16, Math.round(side * 0.04)), Math.max(16, Math.floor(side * 0.25)));
  };

  const minPixelsW = minPxForSide(safeW);
  const minPixelsH = minPxForSide(safeH);

  return {
    minWidth: minPixelsW / safeW,
    minHeight: minPixelsH / safeH,
    minPixelsW,
    minPixelsH,
  };
}

export function normalizeHexColor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const six = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  if (six) return `#${six[1].toUpperCase()}`;
  const three = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (three) {
    const [r, g, b] = three[1].toUpperCase().split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export type DualFocusValidationResult =
  | { ok: true; value: DualFocusCropSettings }
  | { ok: false; error: string; fieldErrors: Record<string, string> };

const FLOAT_TOLERANCE = 1e-6;

function validateRegion(
  raw: unknown,
  key: RegionKey,
  defaultLabel: string,
  minWidth: number,
  minHeight: number,
  fieldErrors: Record<string, string>,
): CropRegion | null {
  if (!isPlainRecord(raw)) {
    fieldErrors[`regions.${key}`] = `Region ${key.toUpperCase()} must be an object.`;
    return null;
  }

  const labelRaw = raw.label === undefined ? defaultLabel : raw.label;
  if (typeof labelRaw !== "string") {
    fieldErrors[`regions.${key}.label`] = "Region label must be a string.";
  }
  const cleanLabel = (typeof labelRaw === "string" ? labelRaw.trim() : defaultLabel).slice(0, 40) || defaultLabel;

  const { x, y, width, height } = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(width) || !isFiniteNumber(height)) {
    fieldErrors[`regions.${key}`] = `Region ${key.toUpperCase()} coordinates must be finite numbers.`;
    return null;
  }
  if (x < -FLOAT_TOLERANCE || y < -FLOAT_TOLERANCE) {
    fieldErrors[`regions.${key}`] = `Region ${key.toUpperCase()} x and y must be >= 0.`;
    return null;
  }
  if (width <= 0 || height <= 0) {
    fieldErrors[`regions.${key}`] = `Region ${key.toUpperCase()} width and height must be > 0.`;
    return null;
  }
  if (x + width > 1 + FLOAT_TOLERANCE || y + height > 1 + FLOAT_TOLERANCE) {
    fieldErrors[`regions.${key}`] = `Region ${key.toUpperCase()} must fit inside normalized bounds (0–1).`;
    return null;
  }
  if (width < minWidth - FLOAT_TOLERANCE || height < minHeight - FLOAT_TOLERANCE) {
    fieldErrors[`regions.${key}`] = `Region ${key.toUpperCase()} is smaller than the minimum crop size.`;
    return null;
  }

  const clampedX = Math.max(0, Math.min(1, x));
  const clampedY = Math.max(0, Math.min(1, y));
  const clampedW = Math.min(1 - clampedX, Math.max(minWidth, width));
  const clampedH = Math.min(1 - clampedY, Math.max(minHeight, height));

  return {
    label: cleanLabel,
    x: clampedX,
    y: clampedY,
    width: clampedW,
    height: clampedH,
  };
}

export function validateDualFocusSettings(
  raw: unknown,
  probedSource?: { width: number; height: number; duration?: number },
): DualFocusValidationResult {
  const fieldErrors: Record<string, string> = {};

  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      error: "Dual Focus settings payload must be a JSON object.",
      fieldErrors: { root: "Invalid settings object." },
    };
  }

  if (raw.version !== DUAL_FOCUS_VERSION) {
    fieldErrors.version = "Unsupported settings schema version (expected version 1).";
  }

  const minBounds = computeMinNormalizedCropSize(
    probedSource?.width ?? DEFAULT_SOURCE_WIDTH,
    probedSource?.height ?? DEFAULT_SOURCE_HEIGHT,
  );

  let sourceMeta: DualFocusSourceMeta | undefined;
  if (raw.source !== undefined) {
    if (!isPlainRecord(raw.source)) {
      fieldErrors.source = "Source metadata must be an object when provided.";
    } else {
      const sw = raw.source.width;
      const sh = raw.source.height;
      const sd = raw.source.duration ?? 0;
      if (!isFiniteNumber(sw) || !isFiniteNumber(sh) || sw <= 0 || sh <= 0 || !isFiniteNumber(sd) || sd < 0) {
        fieldErrors.source = "Source metadata dimensions must be positive finite numbers.";
      } else {
        sourceMeta = { width: Math.round(sw), height: Math.round(sh), duration: sd };
      }
    }
  }

  if (!isPlainRecord(raw.regions)) {
    fieldErrors.regions = "Regions 'a' and 'b' are required.";
  }

  const regionA = isPlainRecord(raw.regions)
    ? validateRegion(raw.regions.a, "a", "Focus 1", minBounds.minWidth, minBounds.minHeight, fieldErrors)
    : null;
  const regionB = isPlainRecord(raw.regions)
    ? validateRegion(raw.regions.b, "b", "Focus 2", minBounds.minWidth, minBounds.minHeight, fieldErrors)
    : null;

  if (!isPlainRecord(raw.composition)) {
    fieldErrors.composition = "Composition settings are required.";
  }

  let composition: DualFocusComposition | null = null;
  if (isPlainRecord(raw.composition)) {
    const layout = raw.composition.layout;
    if (typeof layout !== "string" || !DUAL_FOCUS_LAYOUTS.includes(layout as DualFocusLayout)) {
      fieldErrors["composition.layout"] = "Unsupported composition layout.";
    }

    const primaryRegion = raw.composition.primaryRegion ?? "a";
    if (primaryRegion !== "a" && primaryRegion !== "b") {
      fieldErrors["composition.primaryRegion"] = "Primary region must be 'a' or 'b'.";
    }

    const gapRaw = raw.composition.gap ?? DEFAULT_DUAL_FOCUS_SETTINGS.composition.gap;
    if (!isFiniteNumber(gapRaw) || gapRaw < MIN_GAP_PX || gapRaw > MAX_GAP_PX) {
      fieldErrors["composition.gap"] = `Gap must be between ${MIN_GAP_PX} and ${MAX_GAP_PX} px.`;
    }

    const splitRatioRaw = raw.composition.splitRatio ?? DEFAULT_SPLIT_RATIO;
    if (!isFiniteNumber(splitRatioRaw) || splitRatioRaw < MIN_SPLIT_RATIO || splitRatioRaw > MAX_SPLIT_RATIO) {
      fieldErrors["composition.splitRatio"] = `Split ratio must be between ${MIN_SPLIT_RATIO} and ${MAX_SPLIT_RATIO}.`;
    }

    const bgRaw = raw.composition.background ?? DEFAULT_DUAL_FOCUS_SETTINGS.composition.background;
    let bgType: DualFocusBackgroundType = "solid";
    let bgColor = "#000000";
    if (!isPlainRecord(bgRaw)) {
      fieldErrors["composition.background"] = "Background settings must be an object.";
    } else {
      if (typeof bgRaw.type !== "string" || !DUAL_FOCUS_BACKGROUND_TYPES.includes(bgRaw.type as DualFocusBackgroundType)) {
        fieldErrors["composition.background.type"] = "Background type must be 'solid' or 'blurred'.";
      } else {
        bgType = bgRaw.type as DualFocusBackgroundType;
      }
      if (bgRaw.color !== undefined) {
        const normalizedColor = normalizeHexColor(bgRaw.color);
        if (!normalizedColor) {
          fieldErrors["composition.background.color"] = "Background color must be a valid hex color (#RRGGBB).";
        } else {
          bgColor = normalizedColor;
        }
      }
    }

    const pipRaw = raw.composition.pictureInPicture ?? DEFAULT_DUAL_FOCUS_SETTINGS.composition.pictureInPicture;
    let pipScale = DEFAULT_DUAL_FOCUS_SETTINGS.composition.pictureInPicture.scale;
    let pipPosition: DualFocusPipPosition = DEFAULT_DUAL_FOCUS_SETTINGS.composition.pictureInPicture.position;
    if (!isPlainRecord(pipRaw)) {
      fieldErrors["composition.pictureInPicture"] = "Picture-in-picture settings must be an object.";
    } else {
      const sRaw = pipRaw.scale ?? pipScale;
      if (!isFiniteNumber(sRaw) || sRaw < MIN_PIP_SCALE || sRaw > MAX_PIP_SCALE) {
        fieldErrors["composition.pictureInPicture.scale"] = `Overlay scale must be between ${MIN_PIP_SCALE} and ${MAX_PIP_SCALE}.`;
      } else {
        pipScale = sRaw;
      }
      const posRaw = pipRaw.position ?? pipPosition;
      if (typeof posRaw !== "string" || !DUAL_FOCUS_PIP_POSITIONS.includes(posRaw as DualFocusPipPosition)) {
        fieldErrors["composition.pictureInPicture.position"] = "Invalid picture-in-picture corner position.";
      } else {
        pipPosition = posRaw as DualFocusPipPosition;
      }
    }

    if (
      typeof layout === "string" &&
      DUAL_FOCUS_LAYOUTS.includes(layout as DualFocusLayout) &&
      (primaryRegion === "a" || primaryRegion === "b") &&
      isFiniteNumber(gapRaw) &&
      gapRaw >= MIN_GAP_PX &&
      gapRaw <= MAX_GAP_PX &&
      isFiniteNumber(splitRatioRaw) &&
      splitRatioRaw >= MIN_SPLIT_RATIO &&
      splitRatioRaw <= MAX_SPLIT_RATIO
    ) {
      composition = {
        layout: layout as DualFocusLayout,
        primaryRegion,
        gap: Math.round(gapRaw),
        splitRatio: splitRatioRaw,
        background: { type: bgType, color: bgColor },
        pictureInPicture: { scale: pipScale, position: pipPosition },
      };
    }
  }

  let output: DualFocusOutput | null = null;
  if (!isPlainRecord(raw.output)) {
    fieldErrors.output = "Output settings are required.";
  } else {
    const outW = raw.output.width;
    const outH = raw.output.height;
    const fit = raw.output.fit ?? "cover";

    if (
      !isFiniteNumber(outW) ||
      !Number.isInteger(outW) ||
      outW % 2 !== 0 ||
      outW < MIN_OUTPUT_WIDTH ||
      outW > MAX_OUTPUT_WIDTH
    ) {
      fieldErrors["output.width"] = `Output width must be an even integer between ${MIN_OUTPUT_WIDTH} and ${MAX_OUTPUT_WIDTH}.`;
    }
    if (
      !isFiniteNumber(outH) ||
      !Number.isInteger(outH) ||
      outH % 2 !== 0 ||
      outH < MIN_OUTPUT_HEIGHT ||
      outH > MAX_OUTPUT_HEIGHT
    ) {
      fieldErrors["output.height"] = `Output height must be an even integer between ${MIN_OUTPUT_HEIGHT} and ${MAX_OUTPUT_HEIGHT}.`;
    }
    if (typeof fit !== "string" || !DUAL_FOCUS_FITS.includes(fit as DualFocusFit)) {
      fieldErrors["output.fit"] = "Fit policy must be 'cover' or 'contain'.";
    }

    if (
      isFiniteNumber(outW) &&
      Number.isInteger(outW) &&
      outW % 2 === 0 &&
      outW >= MIN_OUTPUT_WIDTH &&
      outW <= MAX_OUTPUT_WIDTH &&
      isFiniteNumber(outH) &&
      Number.isInteger(outH) &&
      outH % 2 === 0 &&
      outH >= MIN_OUTPUT_HEIGHT &&
      outH <= MAX_OUTPUT_HEIGHT &&
      typeof fit === "string" &&
      DUAL_FOCUS_FITS.includes(fit as DualFocusFit)
    ) {
      output = { width: outW, height: outH, fit: fit as DualFocusFit };
    }
  }

  let trim: DualFocusTrim | undefined;
  if (raw.trim !== undefined) {
    if (!isPlainRecord(raw.trim)) {
      fieldErrors.trim = "Trim range must be an object with start and end.";
    } else {
      const start = raw.trim.start;
      const end = raw.trim.end;
      if (!isFiniteNumber(start) || !isFiniteNumber(end) || start < 0 || end <= start) {
        fieldErrors.trim = "Trim end timestamp must be strictly greater than start timestamp.";
      } else if (
        probedSource?.duration &&
        probedSource.duration > 0 &&
        (start >= probedSource.duration || end > probedSource.duration + 0.5)
      ) {
        fieldErrors.trim = "Trim range exceeds source video duration.";
      } else {
        trim = { start, end };
      }
    }
  }

  const firstError = Object.values(fieldErrors)[0];
  if (firstError || !regionA || !regionB || !composition || !output) {
    return {
      ok: false,
      error: firstError || "Invalid Dual Focus Crop configuration.",
      fieldErrors,
    };
  }

  return {
    ok: true,
    value: {
      version: 1,
      ...(sourceMeta ? { source: sourceMeta } : {}),
      regions: { a: regionA, b: regionB },
      composition,
      output,
      ...(trim ? { trim } : {}),
    },
  };
}
