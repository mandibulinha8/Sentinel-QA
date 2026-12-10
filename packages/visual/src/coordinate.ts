import type { BoundingBox, CoordinateSpace, Point, ScreenshotGeometry } from "./contracts.js";

/**
 * Coordinate reconciliation (instructions §6): map a model-reported bounding
 * box to browser client (viewport) coordinates, correctly handling device
 * pixel ratio, viewport size, image scaling, scroll offsets and iframes.
 *
 * All functions here are PURE (no DOM, no browser) so they are exhaustively
 * unit-testable and deterministic in CI.
 *
 * Coordinate spaces:
 *  - model space: whatever the visual model emits (normalized-1000 / percent /
 *    absolute image pixels).
 *  - image space: pixels of the screenshot image.
 *  - CSS/client space: viewport-relative CSS pixels (what elementFromPoint
 *    consumes). For a full-page capture we also bridge document↔client via
 *    scroll offsets.
 */

/** Normalizes an array/object bbox to {x,y,width,height} given its layout. */
export function normalizeBoxLayout(box: BoundingBox | number[], layout: "xywh" | "x1y1x2y2"): BoundingBox {
  if (Array.isArray(box)) {
    if (box.length !== 4) throw new Error(`Bbox array must have 4 numbers, got ${box.length}`);
    const [a, b, c, d] = box as [number, number, number, number];
    return layout === "xywh"
      ? { x: a, y: b, width: c, height: d }
      : { x: a, y: b, width: c - a, height: d - b };
  }
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

/**
 * Maps a model-space box to image pixel space.
 * - normalized-1000: coordinates are fractions of 1000.
 * - percent: coordinates are fractions of 100.
 * - absolute-pixels: coordinates already are image pixels.
 */
export function modelToImage(
  box: BoundingBox | number[],
  space: CoordinateSpace,
  imageWidth: number,
  imageHeight: number,
  layout: "xywh" | "x1y1x2y2" = "xywh",
): BoundingBox {
  const normalized = normalizeBoxLayout(box, layout);
  switch (space) {
    case "normalized-1000":
      return {
        x: (normalized.x / 1000) * imageWidth,
        y: (normalized.y / 1000) * imageHeight,
        width: (normalized.width / 1000) * imageWidth,
        height: (normalized.height / 1000) * imageHeight,
      };
    case "percent":
      return {
        x: (normalized.x / 100) * imageWidth,
        y: (normalized.y / 100) * imageHeight,
        width: (normalized.width / 100) * imageWidth,
        height: (normalized.height / 100) * imageHeight,
      };
    case "absolute-pixels":
      return normalized;
    default:
      throw new Error(`Unknown coordinate space: ${String(space)}`);
  }
}

/** Converts device pixels to CSS pixels using the device pixel ratio. */
export function devicePixelsToCss(point: Point, devicePixelRatio: number): Point {
  if (devicePixelRatio <= 0) throw new Error("devicePixelRatio must be positive");
  return { x: point.x / devicePixelRatio, y: point.y / devicePixelRatio };
}

/**
 * Maps an image-space box to client (viewport) coordinates.
 *
 * The image linearly represents a page region:
 *  - width always maps to the viewport width;
 *  - height maps to the viewport height (viewport capture) or the full
 *    document height (full-page capture).
 * This inherently accounts for device pixel ratio (a device-resolution image
 * is larger, so each image pixel is a smaller CSS step) and for image scaling
 * (a resized image maps proportionally).
 *
 * For a full-page capture the resulting Y is a DOCUMENT coordinate; it is
 * converted back to a CLIENT coordinate by subtracting the scroll offset,
 * because elementFromPoint works in viewport space.
 */
export function imageToClientBox(box: BoundingBox, geometry: ScreenshotGeometry): BoundingBox {
  const { imageWidth, imageHeight, viewportWidth, viewportHeight, fullPage, scrollX = 0, scrollY = 0, documentHeight } = geometry;
  if (imageWidth <= 0 || imageHeight <= 0) throw new Error("Image dimensions must be positive");
  if (viewportWidth <= 0 || viewportHeight <= 0) throw new Error("Viewport dimensions must be positive");

  const regionHeight = fullPage ? (documentHeight ?? viewportHeight) : viewportHeight;
  const scaleX = viewportWidth / imageWidth;
  const scaleY = regionHeight / imageHeight;

  const documentX = box.x * scaleX;
  const documentY = box.y * scaleY;

  // Viewport captures are already client-relative; full-page captures are in
  // document space and must be shifted back into the viewport.
  return {
    x: fullPage ? documentX - scrollX : documentX,
    y: fullPage ? documentY - scrollY : documentY,
    width: box.width * scaleX,
    height: box.height * scaleY,
  };
}

/** Full chain: model space → image space → client (viewport) space. */
export function modelToClientBox(
  box: BoundingBox | number[],
  space: CoordinateSpace,
  geometry: ScreenshotGeometry,
  layout: "xywh" | "x1y1x2y2" = "xywh",
): BoundingBox {
  const imageBox = modelToImage(box, space, geometry.imageWidth, geometry.imageHeight, layout);
  return imageToClientBox(imageBox, geometry);
}

/** Center point of a box. */
export function centerOf(box: BoundingBox): Point {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** True when `point` lies inside `box` (inclusive of edges). */
export function pointInBox(point: Point, box: BoundingBox): boolean {
  return (
    point.x >= box.x - 1e-6 &&
    point.x <= box.x + box.width + 1e-6 &&
    point.y >= box.y - 1e-6 &&
    point.y <= box.y + box.height + 1e-6
  );
}

/**
 * Translates a client point into the coordinate space of a nested frame:
 * subtracts the frame's client-space offset. Used to walk elementFromPoint
 * through iframes (the inner document is addressed relatively).
 */
export function translateIntoFrame(point: Point, frameBox: BoundingBox): Point {
  return { x: point.x - frameBox.x, y: point.y - frameBox.y };
}

/** Clamps a box so it stays within the given bounds (for viewport safety). */
export function clampBox(box: BoundingBox, bounds: { width: number; height: number }): BoundingBox {
  const x = Math.max(0, Math.min(box.x, bounds.width));
  const y = Math.max(0, Math.min(box.y, bounds.height));
  const width = Math.max(0, Math.min(box.width, bounds.width - x));
  const height = Math.max(0, Math.min(box.height, bounds.height - y));
  return { x, y, width, height };
}
