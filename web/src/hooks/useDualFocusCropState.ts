"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_DUAL_FOCUS_SETTINGS,
  DUAL_FOCUS_ARRANGEMENT_PRESETS,
  cloneDualFocusSettings,
  computeMinNormalizedCropSize,
  validateDualFocusSettings,
  type CropRegion,
  type DualFocusComposition,
  type DualFocusCropSettings,
  type DualFocusOutput,
  type DualFocusTrim,
  type RegionKey,
} from "@/lib/dualFocusSchema";
import { nudgeCropRegion, updateCropRegionField } from "@/lib/dualFocusGeometry";

const MAX_HISTORY = 40;

export function useDualFocusCropState(
  sourceMeta: { width: number; height: number; duration: number },
  initialSettings?: DualFocusCropSettings,
) {
  const [settings, setSettings] = useState<DualFocusCropSettings>(() =>
    cloneDualFocusSettings(initialSettings ?? DEFAULT_DUAL_FOCUS_SETTINGS),
  );
  const [selectedRegion, setSelectedRegion] = useState<RegionKey>("a");
  const [past, setPast] = useState<DualFocusCropSettings[]>([]);
  const [future, setFuture] = useState<DualFocusCropSettings[]>([]);

  const settingsRef = useRef<DualFocusCropSettings>(settings);
  const pastRef = useRef<DualFocusCropSettings[]>(past);
  const futureRef = useRef<DualFocusCropSettings[]>(future);
  const gestureStartSnapshotRef = useRef<DualFocusCropSettings | null>(null);

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  useEffect(() => {
    pastRef.current = past;
  }, [past]);

  useEffect(() => {
    futureRef.current = future;
  }, [future]);

  const minBounds = useMemo(
    () => computeMinNormalizedCropSize(sourceMeta.width, sourceMeta.height),
    [sourceMeta.width, sourceMeta.height],
  );

  const validation = useMemo(
    () =>
      validateDualFocusSettings(
        settings,
        sourceMeta.width > 0 && sourceMeta.height > 0
          ? {
              width: sourceMeta.width,
              height: sourceMeta.height,
              duration: sourceMeta.duration,
            }
          : undefined,
      ),
    [settings, sourceMeta.width, sourceMeta.height, sourceMeta.duration],
  );

  const commit = useCallback((updater: (prev: DualFocusCropSettings) => DualFocusCropSettings) => {
    const prev = settingsRef.current;
    const next = updater(prev);
    if (JSON.stringify(next) === JSON.stringify(prev)) return;
    const nextPast = [...pastRef.current.slice(-(MAX_HISTORY - 1)), cloneDualFocusSettings(prev)];
    pastRef.current = nextPast;
    futureRef.current = [];
    settingsRef.current = next;
    setPast(nextPast);
    setFuture([]);
    setSettings(next);
  }, []);

  const beginGesture = useCallback(() => {
    gestureStartSnapshotRef.current = cloneDualFocusSettings(settingsRef.current);
  }, []);

  const updateTransientRegion = useCallback((key: RegionKey, nextRegion: CropRegion) => {
    const prev = settingsRef.current;
    const next: DualFocusCropSettings = {
      ...prev,
      regions: {
        ...prev.regions,
        [key]: nextRegion,
      },
    };
    settingsRef.current = next;
    setSettings(next);
  }, []);

  const endGesture = useCallback(() => {
    const startSnap = gestureStartSnapshotRef.current;
    gestureStartSnapshotRef.current = null;
    if (!startSnap) return;
    if (JSON.stringify(startSnap) !== JSON.stringify(settingsRef.current)) {
      const nextPast = [...pastRef.current.slice(-(MAX_HISTORY - 1)), startSnap];
      pastRef.current = nextPast;
      futureRef.current = [];
      setPast(nextPast);
      setFuture([]);
    }
  }, []);

  const undo = useCallback(() => {
    const curPast = pastRef.current;
    if (curPast.length === 0) return;
    const previous = curPast[curPast.length - 1];
    const nextPast = curPast.slice(0, -1);
    const nextFuture = [
      cloneDualFocusSettings(settingsRef.current),
      ...futureRef.current.slice(0, MAX_HISTORY - 1),
    ];
    const next = cloneDualFocusSettings(previous);
    pastRef.current = nextPast;
    futureRef.current = nextFuture;
    settingsRef.current = next;
    setPast(nextPast);
    setFuture(nextFuture);
    setSettings(next);
  }, []);

  const redo = useCallback(() => {
    const curFuture = futureRef.current;
    if (curFuture.length === 0) return;
    const [nextItem, ...rest] = curFuture;
    const nextPast = [
      ...pastRef.current.slice(-(MAX_HISTORY - 1)),
      cloneDualFocusSettings(settingsRef.current),
    ];
    const next = cloneDualFocusSettings(nextItem);
    pastRef.current = nextPast;
    futureRef.current = rest;
    settingsRef.current = next;
    setPast(nextPast);
    setFuture(rest);
    setSettings(next);
  }, []);

  const updateRegionNumericField = useCallback(
    (key: RegionKey, field: "x" | "y" | "width" | "height", value: number) => {
      commit((prev) => ({
        ...prev,
        regions: {
          ...prev.regions,
          [key]: updateCropRegionField(
            prev.regions[key],
            field,
            value,
            minBounds.minWidth,
            minBounds.minHeight,
          ),
        },
      }));
    },
    [commit, minBounds.minWidth, minBounds.minHeight],
  );

  const nudgeRegion = useCallback(
    (key: RegionKey, arrowKey: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown", shiftKey: boolean) => {
      commit((prev) => ({
        ...prev,
        regions: {
          ...prev.regions,
          [key]: nudgeCropRegion(prev.regions[key], arrowKey, shiftKey),
        },
      }));
    },
    [commit],
  );

  const setRegionLabel = useCallback(
    (key: RegionKey, label: string) => {
      commit((prev) => ({
        ...prev,
        regions: {
          ...prev.regions,
          [key]: {
            ...prev.regions[key],
            label: label.slice(0, 40),
          },
        },
      }));
    },
    [commit],
  );

  const resetRegion = useCallback(
    (key: RegionKey) => {
      commit((prev) => ({
        ...prev,
        regions: {
          ...prev.regions,
          [key]: { ...DEFAULT_DUAL_FOCUS_SETTINGS.regions[key] },
        },
      }));
    },
    [commit],
  );

  const resetAll = useCallback(() => {
    commit(() => cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS));
  }, [commit]);

  const swapRegions = useCallback(() => {
    commit((prev) => ({
      ...prev,
      composition: {
        ...prev.composition,
        primaryRegion: prev.composition.primaryRegion === "a" ? "b" : "a",
      },
    }));
  }, [commit]);

  const applyArrangementPreset = useCallback(
    (presetId: string) => {
      const preset = DUAL_FOCUS_ARRANGEMENT_PRESETS.find((item) => item.id === presetId);
      if (!preset) return;
      commit((prev) => ({
        ...prev,
        regions: {
          a: { ...prev.regions.a, ...preset.regions.a },
          b: { ...prev.regions.b, ...preset.regions.b },
        },
        composition: preset.layout
          ? { ...prev.composition, layout: preset.layout }
          : prev.composition,
      }));
    },
    [commit],
  );

  const updateComposition = useCallback(
    (
      patch: Partial<Omit<DualFocusComposition, "background" | "pictureInPicture">> & {
        background?: Partial<DualFocusComposition["background"]>;
        pictureInPicture?: Partial<DualFocusComposition["pictureInPicture"]>;
      },
    ) => {
      commit((prev) => ({
        ...prev,
        composition: {
          ...prev.composition,
          ...patch,
          background: patch.background
            ? { ...prev.composition.background, ...patch.background }
            : prev.composition.background,
          pictureInPicture: patch.pictureInPicture
            ? { ...prev.composition.pictureInPicture, ...patch.pictureInPicture }
            : prev.composition.pictureInPicture,
        },
      }));
    },
    [commit],
  );

  const updateOutput = useCallback(
    (patch: Partial<DualFocusOutput>) => {
      commit((prev) => ({
        ...prev,
        output: {
          ...prev.output,
          ...patch,
        },
      }));
    },
    [commit],
  );

  const updateTrim = useCallback(
    (trim: DualFocusTrim | undefined) => {
      commit((prev) => {
        const next = { ...prev };
        if (trim) next.trim = trim;
        else delete next.trim;
        return next;
      });
    },
    [commit],
  );

  const loadSettings = useCallback((nextSettings: DualFocusCropSettings) => {
    const cloned = cloneDualFocusSettings(nextSettings);
    settingsRef.current = cloned;
    pastRef.current = [];
    futureRef.current = [];
    setSettings(cloned);
    setPast([]);
    setFuture([]);
  }, []);

  return {
    settings,
    settingsRef,
    selectedRegion,
    setSelectedRegion,
    minBounds,
    validation,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    undo,
    redo,
    beginGesture,
    updateTransientRegion,
    endGesture,
    updateRegionNumericField,
    nudgeRegion,
    setRegionLabel,
    resetRegion,
    resetAll,
    swapRegions,
    applyArrangementPreset,
    updateComposition,
    updateOutput,
    updateTrim,
    loadSettings,
  };
}
