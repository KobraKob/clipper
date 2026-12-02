import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_DUAL_FOCUS_SETTINGS,
  cloneDualFocusSettings,
  computeMinNormalizedCropSize,
  normalizeHexColor,
  validateDualFocusSettings,
} from "../src/lib/dualFocusSchema.ts";
import {
  computeCompositionPlan,
  computePanelFit,
  computeSourceCropPixels,
  getRenderedVideoBounds,
  moveCropRegion,
  nudgeCropRegion,
  pointerToNormalized,
  resizeCropRegion,
  updateCropRegionField,
} from "../src/lib/dualFocusGeometry.ts";

test("computeSourceCropPixels produces encoder-safe even bounds inside source frame", () => {
  const cropA = computeSourceCropPixels(
    { x: 0.04, y: 0.04, width: 0.28, height: 0.32 },
    1920,
    1080,
  );
  assert.equal(cropA.x % 2, 0);
  assert.equal(cropA.y % 2, 0);
  assert.equal(cropA.width % 2, 0);
  assert.equal(cropA.height % 2, 0);
  assert.ok(cropA.x >= 0 && cropA.y >= 0);
  assert.ok(cropA.x + cropA.width <= 1920);
  assert.ok(cropA.y + cropA.height <= 1080);

  // Boundary clamp at right/bottom edge with odd source dimensions
  const edgeCrop = computeSourceCropPixels(
    { x: 0.75, y: 0.75, width: 0.25, height: 0.25 },
    641,
    361,
  );
  assert.equal(edgeCrop.width % 2, 0);
  assert.equal(edgeCrop.height % 2, 0);
  assert.ok(edgeCrop.x + edgeCrop.width <= 641);
  assert.ok(edgeCrop.y + edgeCrop.height <= 361);
});

test("getRenderedVideoBounds and pointerToNormalized handle letterboxing and pillarboxing", () => {
  // 16:9 video inside square 1000x1000 container -> letterboxed vertically
  const letterbox = getRenderedVideoBounds(1000, 1000, 1920, 1080);
  assert.equal(letterbox.offsetX, 0);
  assert.equal(letterbox.renderedW, 1000);
  assert.ok(Math.abs(letterbox.renderedH - 562.5) < 0.01);
  assert.ok(Math.abs(letterbox.offsetY - 218.75) < 0.01);

  const centerPt = pointerToNormalized(
    500,
    500,
    { left: 0, top: 0, width: 1000, height: 1000 },
    1920,
    1080,
  );
  assert.ok(Math.abs(centerPt.x - 0.5) < 0.001);
  assert.ok(Math.abs(centerPt.y - 0.5) < 0.001);

  // Pointer in top letterbox bar clamps cleanly to y=0
  const topLetterbox = pointerToNormalized(
    500,
    50,
    { left: 0, top: 0, width: 1000, height: 1000 },
    1920,
    1080,
  );
  assert.equal(topLetterbox.y, 0);

  // 9:16 portrait video inside 1600x900 landscape container -> pillarboxed horizontally
  const pillarbox = getRenderedVideoBounds(1600, 900, 1080, 1920);
  assert.equal(pillarbox.offsetY, 0);
  assert.equal(pillarbox.renderedH, 900);
  assert.ok(Math.abs(pillarbox.renderedW - 506.25) < 0.01);
  assert.ok(Math.abs(pillarbox.offsetX - 546.875) < 0.01);
});

test("moveCropRegion clamps without shrinking rectangle at boundaries", () => {
  const region = { label: "Focus 1", x: 0.7, y: 0.7, width: 0.25, height: 0.25 };
  const movedRight = moveCropRegion(region, 0.5, 0.5);
  assert.ok(Math.abs(movedRight.x - 0.75) < 1e-9);
  assert.ok(Math.abs(movedRight.y - 0.75) < 1e-9);
  assert.equal(movedRight.width, 0.25);
  assert.equal(movedRight.height, 0.25);

  const movedLeft = moveCropRegion(region, -2, -2);
  assert.equal(movedLeft.x, 0);
  assert.equal(movedLeft.y, 0);
  assert.equal(movedLeft.width, 0.25);
  assert.equal(movedLeft.height, 0.25);
});

test("resizeCropRegion handles all 8 edges/corners, anchoring opposite edge and enforcing minimum size", () => {
  const base = { label: "Focus 1", x: 0.2, y: 0.2, width: 0.4, height: 0.4 };
  const minW = 0.05;
  const minH = 0.05;

  // NW resize shrinks from top-left while bottom-right stays fixed at (0.6, 0.6)
  const nw = resizeCropRegion(base, "nw", 0.5, 0.5, minW, minH);
  assert.ok(Math.abs(nw.x + nw.width - 0.6) < 1e-9);
  assert.ok(Math.abs(nw.y + nw.height - 0.6) < 1e-9);
  assert.ok(nw.width >= minW - 1e-9);
  assert.ok(nw.height >= minH - 1e-9);

  // SE resize expands to max boundary (1, 1) while top-left stays at (0.2, 0.2)
  const se = resizeCropRegion(base, "se", 1.5, 1.5, minW, minH);
  assert.equal(se.x, 0.2);
  assert.equal(se.y, 0.2);
  assert.ok(Math.abs(se.width - 0.8) < 1e-9);
  assert.ok(Math.abs(se.height - 0.8) < 1e-9);

  // Edge handles modify only single axis
  const n = resizeCropRegion(base, "n", 0.2, -0.5, minW, minH);
  assert.equal(n.x, base.x);
  assert.equal(n.width, base.width);
  assert.equal(n.y, 0);
  assert.ok(Math.abs(n.height - 0.6) < 1e-9);

  const e = resizeCropRegion(base, "e", -0.5, 0.2, minW, minH);
  assert.equal(e.y, base.y);
  assert.equal(e.height, base.height);
  assert.ok(Math.abs(e.width - minW) < 1e-9);

  for (const handle of ["n", "s", "e", "w", "nw", "ne", "sw", "se"]) {
    const resized = resizeCropRegion(base, handle, 0.02, -0.02, minW, minH);
    assert.ok(resized.x >= 0 && resized.y >= 0);
    assert.ok(resized.x + resized.width <= 1 + 1e-9);
    assert.ok(resized.y + resized.height <= 1 + 1e-9);
  }
});

test("nudgeCropRegion and updateCropRegionField respect steps and bounds", () => {
  const base = { label: "Focus 1", x: 0.5, y: 0.5, width: 0.2, height: 0.2 };
  const smallStep = nudgeCropRegion(base, "ArrowRight", false);
  assert.ok(Math.abs(smallStep.x - 0.505) < 1e-9);

  const bigStep = nudgeCropRegion(base, "ArrowLeft", true);
  assert.ok(Math.abs(bigStep.x - 0.47) < 1e-9);

  const updatedW = updateCropRegionField(base, "width", 0.9, 0.05, 0.05);
  assert.ok(Math.abs(updatedW.width - 0.5) < 1e-9); // clamped to 1 - x
});

test("computeCompositionPlan matches Stacked, Picture-in-Picture, and Equal Split layouts", () => {
  const base = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);

  // Stacked
  const stacked = computeCompositionPlan(base, 1920, 1080);
  assert.equal(stacked.panels.length, 2);
  assert.equal(stacked.panels[0].regionKey, "a");
  assert.equal(stacked.panels[1].regionKey, "b");
  assert.equal(stacked.panels[0].panelRect.y, 0);
  assert.equal(
    stacked.panels[1].panelRect.y - stacked.panels[0].panelRect.height,
    12,
  );
  assert.equal(stacked.panels[1].panelRect.y + stacked.panels[1].panelRect.height, 1920);

  // Equal split
  const eqSettings = cloneDualFocusSettings(base);
  eqSettings.composition.layout = "equal_split";
  eqSettings.composition.primaryRegion = "b";
  eqSettings.composition.gap = 20;
  const eqPlan = computeCompositionPlan(eqSettings, 1920, 1080);
  assert.equal(eqPlan.panels[0].regionKey, "b");
  assert.equal(eqPlan.panels[1].regionKey, "a");
  assert.equal(eqPlan.panels[0].panelRect.height, eqPlan.panels[1].panelRect.height);
  assert.equal(eqPlan.panels[1].panelRect.y - eqPlan.panels[0].panelRect.height, 20);

  // Picture-in-Picture
  const pipSettings = cloneDualFocusSettings(base);
  pipSettings.composition.layout = "picture_in_picture";
  pipSettings.composition.primaryRegion = "b";
  pipSettings.composition.pictureInPicture = { scale: 0.3, position: "bottom-right" };
  const pipPlan = computeCompositionPlan(pipSettings, 1920, 1080);
  assert.equal(pipPlan.panels[0].panelRect.width, 1080);
  assert.equal(pipPlan.panels[0].panelRect.height, 1920);
  assert.equal(pipPlan.panels[1].regionKey, "a");
  assert.ok(pipPlan.panels[1].panelRect.x > 500);
  assert.ok(pipPlan.panels[1].panelRect.y > 1000);
  assert.equal(pipPlan.panels[1].borderWidth, 2);
});

test("computePanelFit handles cover and contain accurately", () => {
  const cover = computePanelFit(400, 400, 0, 0, 1080, 600, "cover");
  assert.equal(cover.drawW, 1080);
  assert.equal(cover.drawH, 600);
  assert.ok(cover.scaledW >= 1080 && cover.scaledH >= 600);

  const contain = computePanelFit(400, 400, 0, 100, 1080, 600, "contain");
  assert.equal(contain.drawW, 600);
  assert.equal(contain.drawH, 600);
  assert.equal(contain.drawX, 240);
  assert.equal(contain.drawY, 100);
});

test("validateDualFocusSettings accepts valid config and rejects malformed/out-of-bounds payloads", () => {
  const valid = validateDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS, { width: 1920, height: 1080 });
  assert.equal(valid.ok, true);

  // Overlapping and identical regions are valid
  const identical = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  identical.regions.b = { ...identical.regions.a };
  assert.equal(validateDualFocusSettings(identical, { width: 1920, height: 1080 }).ok, true);

  // Reject NaN / Infinity
  const nanCase = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  nanCase.regions.a.x = Number.NaN;
  assert.equal(validateDualFocusSettings(nanCase).ok, false);

  const infCase = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  infCase.regions.b.width = Number.POSITIVE_INFINITY;
  assert.equal(validateDualFocusSettings(infCase).ok, false);

  // Reject out-of-bounds region
  const oobCase = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  oobCase.regions.a.x = 0.8;
  oobCase.regions.a.width = 0.3;
  assert.equal(validateDualFocusSettings(oobCase).ok, false);

  // Reject unsupported layout
  const badLayout = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  // @ts-expect-error testing invalid runtime payload
  badLayout.composition.layout = "freeform_magic";
  assert.equal(validateDualFocusSettings(badLayout).ok, false);

  // Reject tiny sliver below min size
  const tiny = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  tiny.regions.a.width = 0.005;
  assert.equal(validateDualFocusSettings(tiny, { width: 1920, height: 1080 }).ok, false);

  // Reject odd output dimensions
  const oddOut = cloneDualFocusSettings(DEFAULT_DUAL_FOCUS_SETTINGS);
  oddOut.output.width = 1081;
  assert.equal(validateDualFocusSettings(oddOut).ok, false);

  // Low-res source derives appropriate minimum bounds
  const lowResMin = computeMinNormalizedCropSize(64, 64);
  assert.equal(lowResMin.minPixelsW, 16);
  assert.equal(normalizeHexColor("#abc"), "#AABBCC");
  assert.equal(normalizeHexColor("red;drawbox"), null);
});
