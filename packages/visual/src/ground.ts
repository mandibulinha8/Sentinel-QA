import type { Page } from "@sentinelqa/browser";
import type { RecordedElement } from "@sentinelqa/browser";
import { buildCandidates, deriveLogicalId } from "@sentinelqa/recorder";
import type { LocatedCandidate } from "@sentinelqa/elements";
import {
  type GroundedDomElement,
  type GroundedTarget,
  type GroundingRequest,
  type GroundingResult,
  type ScreenshotGeometry,
  type VisualDependency,
  type VisualGroundingAdapter,
} from "./contracts.js";
import { elementAtPoint } from "./dom.js";

/**
 * Visual grounding pipeline (instructions §6): screenshot → model →
 * coordinates → DOM reconciliation → semantic identity → stable locator →
 * dependency verdict.
 *
 * Vision complements the DOM: when the grounded element has a reasonable DOM
 * alternative (testid/role/label/id candidates), the result prefers it and
 * no coordinate interaction is needed. Coordinate-only interaction is
 * reserved for explicit exceptions (canvas regions, elements without any
 * stable locator) and those targets are marked visual-dependent.
 */

/** Reads PNG dimensions from the IHDR header (no image library needed). */
export function pngDimensions(buffer: Uint8Array): { width: number; height: number } {
  // PNG layout: 8-byte signature, then the IHDR chunk: length(4) "IHDR"(4)
  // width(4, big-endian) height(4, big-endian).
  if (buffer.length < 24) throw new Error("Screenshot buffer too small for a PNG header");
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index++) {
    if (buffer[index] !== signature[index]) throw new Error("Screenshot is not a PNG");
  }
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) throw new Error("PNG dimensions are zero");
  return { width, height };
}

/** Captures the screenshot + geometry needed for coordinate reconciliation. */
export async function captureGroundingContext(
  page: Page,
  options: { fullPage?: boolean } = {},
): Promise<{ screenshot: Uint8Array; geometry: ScreenshotGeometry }> {
  const fullPage = options.fullPage ?? false;
  const screenshot = await page.screenshot({ fullPage });
  const { width, height } = pngDimensions(screenshot);
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error("Page has no viewport size");
  const devicePixelRatio = (await page.evaluate(() => window.devicePixelRatio)) as number;
  const scroll = (await page.evaluate(() => ({ x: window.scrollX, y: window.scrollY }))) as { x: number; y: number };
  const documentHeight = fullPage
    ? ((await page.evaluate(() => document.documentElement.scrollHeight)) as number)
    : viewport.height;
  return {
    screenshot: new Uint8Array(screenshot),
    geometry: {
      imageWidth: width,
      imageHeight: height,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      devicePixelRatio,
      fullPage,
      scrollX: scroll.x,
      scrollY: scroll.y,
      documentHeight,
    },
  };
}

/** Maps a grounded DOM element to the recorder's RecordedElement shape. */
export function toRecordedElement(element: GroundedDomElement): RecordedElement {
  return {
    tag: element.tag,
    role: element.role,
    accessibleName: element.accessibleName,
    testId: element.testId,
    id: element.id,
    name: element.name,
    type: element.type,
    placeholder: element.placeholder,
    text: element.text,
    value: null,
    checked: null,
    disabled: false,
    href: element.attributes["href"] ?? null,
    formAction: null,
    attributes: element.attributes,
  };
}

/**
 * DOM-first verdict (instructions §6): does this element have a reasonable
 * DOM alternative? Canvas regions and locator-less elements do not.
 */
export function visualDependencyFor(element: GroundedDomElement | null, candidates: readonly LocatedCandidate[]): VisualDependency {
  if (element === null) {
    return {
      required: true,
      reason: "no-stable-locator",
      explanation: "Nothing is hittable at the grounded point; coordinate interaction is the only option.",
    };
  }
  if (candidates.length > 0) {
    return {
      required: false,
      reason: null,
      explanation: "The element has stable DOM locator candidates — vision located it, DOM will drive it.",
    };
  }
  return {
    required: true,
    reason: element.tag === "canvas" ? "canvas-region" : "no-stable-locator",
    explanation:
      element.tag === "canvas"
        ? "Canvas regions have no DOM structure to locate; coordinate interaction is required."
        : "The element exposes no stable locator (no testid/role/label/id); coordinate interaction is required.",
  };
}

export interface GroundVisualElementOptions {
  adapter: VisualGroundingAdapter;
  /** Logical id namespace for the proposed identity. */
  namespace?: string;
  /** Capture options (fullPage, ...). */
  capture?: { fullPage?: boolean };
}

/**
 * Full grounding pipeline against a live page: capture → ground → reconcile
 * → identify → dependency verdict. The caller decides how to act on the
 * result (register the element, interact by coordinates when marked).
 */
export async function groundVisualElement(
  page: Page,
  description: string,
  options: GroundVisualElementOptions,
): Promise<GroundedTarget> {
  const capture = await captureGroundingContext(page, options.capture ?? {});
  const request: GroundingRequest = { description, screenshot: capture.screenshot, geometry: capture.geometry };
  const grounding: GroundingResult = await options.adapter.ground(request);

  // DOM reconciliation at the grounded point (iframes handled).
  const element = await elementAtPoint(page, grounding.clientPoint);

  // Semantic identity + strict-priority candidates (recorder logic reused).
  let candidates: LocatedCandidate[] = [];
  let logicalId: string | null = null;
  if (element !== null) {
    const recorded = toRecordedElement(element);
    const proposed = buildCandidates(recorded);
    // Provenance: located through visual grounding (AI vision discovery).
    candidates = proposed.map((located) => ({
      candidate: located.candidate,
      meta: { rank: located.meta.rank, source: "ai" as const, note: "Located via visual grounding" },
    }));
    logicalId = deriveLogicalId(recorded, options.namespace);
  }

  return {
    description,
    grounding,
    element,
    candidates,
    logicalId,
    dependency: visualDependencyFor(element, candidates),
  };
}
