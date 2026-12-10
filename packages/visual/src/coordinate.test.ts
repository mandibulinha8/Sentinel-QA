import { describe, expect, it } from "vitest";
import {
  centerOf,
  clampBox,
  devicePixelsToCss,
  imageToClientBox,
  modelToClientBox,
  modelToImage,
  normalizeBoxLayout,
  pointInBox,
  translateIntoFrame,
} from "./coordinate.js";
import type { ScreenshotGeometry } from "./contracts.js";

/**
 * Coordinate reconciliation tests (instructions §6): DPR, viewport, scroll,
 * iframe offsets and image scaling must all map correctly and deterministically.
 */

const VIEWPORT_GEOMETRY: ScreenshotGeometry = {
  imageWidth: 1440,
  imageHeight: 900,
  viewportWidth: 1440,
  viewportHeight: 900,
  devicePixelRatio: 1,
  fullPage: false,
};

describe("normalizeBoxLayout", () => {
  it("passes through xywh objects", () => {
    expect(normalizeBoxLayout({ x: 1, y: 2, width: 3, height: 4 }, "xywh")).toEqual({ x: 1, y: 2, width: 3, height: 4 });
  });

  it("converts x1y1x2y2 arrays", () => {
    expect(normalizeBoxLayout([10, 20, 50, 80], "x1y1x2y2")).toEqual({ x: 10, y: 20, width: 40, height: 60 });
  });

  it("converts xywh arrays", () => {
    expect(normalizeBoxLayout([10, 20, 30, 40], "xywh")).toEqual({ x: 10, y: 20, width: 30, height: 40 });
  });

  it("rejects malformed arrays", () => {
    expect(() => normalizeBoxLayout([1, 2, 3], "xywh")).toThrow();
  });
});

describe("modelToImage", () => {
  it("maps normalized-1000 to image pixels", () => {
    // 500/1000 of a 1440x900 image → 720x450 origin, half size.
    const box = modelToImage({ x: 500, y: 500, width: 500, height: 500 }, "normalized-1000", 1440, 900);
    expect(box).toEqual({ x: 720, y: 450, width: 720, height: 450 });
  });

  it("maps percent to image pixels", () => {
    const box = modelToImage({ x: 50, y: 50, width: 25, height: 25 }, "percent", 1000, 800);
    expect(box).toEqual({ x: 500, y: 400, width: 250, height: 200 });
  });

  it("passes absolute pixels through", () => {
    const box = modelToImage({ x: 10, y: 20, width: 30, height: 40 }, "absolute-pixels", 1440, 900);
    expect(box).toEqual({ x: 10, y: 20, width: 30, height: 40 });
  });

  it("handles x1y1x2y2 arrays in normalized space", () => {
    const box = modelToImage([0, 0, 1000, 1000], "normalized-1000", 800, 600, "x1y1x2y2");
    expect(box).toEqual({ x: 0, y: 0, width: 800, height: 600 });
  });
});

describe("imageToClientBox", () => {
  it("identity when image matches viewport at DPR 1", () => {
    const box = imageToClientBox({ x: 100, y: 200, width: 50, height: 60 }, VIEWPORT_GEOMETRY);
    expect(box).toEqual({ x: 100, y: 200, width: 50, height: 60 });
  });

  it("accounts for device pixel ratio (device-resolution image)", () => {
    // A 2x DPR capture: the image is twice the viewport in pixels.
    const geometry: ScreenshotGeometry = { ...VIEWPORT_GEOMETRY, imageWidth: 2880, imageHeight: 1800, devicePixelRatio: 2 };
    // Image pixel (200, 400) → CSS (100, 200).
    const box = imageToClientBox({ x: 200, y: 400, width: 100, height: 100 }, geometry);
    expect(box).toEqual({ x: 100, y: 200, width: 50, height: 50 });
  });

  it("accounts for image scaling (resized screenshot)", () => {
    // Image resized to half the viewport width (DPR 1).
    const geometry: ScreenshotGeometry = { ...VIEWPORT_GEOMETRY, imageWidth: 720, imageHeight: 450 };
    // Image pixel (360, 225) → CSS (720, 450) (center of the viewport).
    const box = imageToClientBox({ x: 360, y: 225, width: 100, height: 100 }, geometry);
    expect(box).toEqual({ x: 720, y: 450, width: 200, height: 200 });
  });

  it("full-page capture maps document Y back to client via scroll", () => {
    const geometry: ScreenshotGeometry = {
      imageWidth: 1440,
      imageHeight: 2700,
      viewportWidth: 1440,
      viewportHeight: 900,
      devicePixelRatio: 1,
      fullPage: true,
      scrollY: 300,
      documentHeight: 2700,
    };
    // Document Y 1200 with scroll 300 → client Y 900.
    const box = imageToClientBox({ x: 0, y: 1200, width: 100, height: 100 }, geometry);
    expect(box).toEqual({ x: 0, y: 900, width: 100, height: 100 });
  });

  it("rejects degenerate geometry", () => {
    expect(() => imageToClientBox({ x: 0, y: 0, width: 1, height: 1 }, { ...VIEWPORT_GEOMETRY, imageWidth: 0 })).toThrow();
    expect(() => imageToClientBox({ x: 0, y: 0, width: 1, height: 1 }, { ...VIEWPORT_GEOMETRY, viewportWidth: 0 })).toThrow();
  });
});

describe("modelToClientBox (full chain)", () => {
  it("normalized-1000 box covering the whole image maps to the viewport", () => {
    const box = modelToClientBox({ x: 0, y: 0, width: 1000, height: 1000 }, "normalized-1000", VIEWPORT_GEOMETRY);
    expect(box).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
  });

  it("center of a centered normalized box is the viewport center", () => {
    const box = modelToClientBox({ x: 400, y: 400, width: 200, height: 200 }, "normalized-1000", VIEWPORT_GEOMETRY);
    expect(centerOf(box)).toEqual({ x: 720, y: 450 });
  });
});

describe("devicePixelsToCss", () => {
  it("divides by the device pixel ratio", () => {
    expect(devicePixelsToCss({ x: 200, y: 400 }, 2)).toEqual({ x: 100, y: 200 });
    expect(devicePixelsToCss({ x: 100, y: 200 }, 1)).toEqual({ x: 100, y: 200 });
  });

  it("rejects non-positive ratios", () => {
    expect(() => devicePixelsToCss({ x: 1, y: 1 }, 0)).toThrow();
  });
});

describe("pointInBox / translateIntoFrame / clampBox", () => {
  it("pointInBox is inclusive of edges", () => {
    const box = { x: 10, y: 10, width: 20, height: 20 };
    expect(pointInBox({ x: 10, y: 10 }, box)).toBe(true);
    expect(pointInBox({ x: 30, y: 30 }, box)).toBe(true);
    expect(pointInBox({ x: 20, y: 20 }, box)).toBe(true);
    expect(pointInBox({ x: 5, y: 20 }, box)).toBe(false);
    expect(pointInBox({ x: 31, y: 20 }, box)).toBe(false);
  });

  it("translateIntoFrame subtracts the frame offset", () => {
    expect(translateIntoFrame({ x: 350, y: 260 }, { x: 300, y: 200, width: 100, height: 100 })).toEqual({ x: 50, y: 60 });
  });

  it("clampBox keeps the box within bounds", () => {
    expect(clampBox({ x: -10, y: -10, width: 100, height: 100 }, { width: 50, height: 50 })).toEqual({
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    });
    expect(clampBox({ x: 40, y: 40, width: 100, height: 100 }, { width: 100, height: 100 })).toEqual({
      x: 40,
      y: 40,
      width: 60,
      height: 60,
    });
  });
});
