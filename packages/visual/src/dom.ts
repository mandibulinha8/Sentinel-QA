import { ensureCollectorShim, type Page } from "@sentinelqa/browser";
import type { BoundingBox, GroundedDomElement, Point } from "./contracts.js";

/**
 * Coordinate → DOM reconciliation (instructions §6, steps 4–6): given a
 * grounded client point, find the DOM element under it (walking through
 * same-origin iframes with their offsets) and capture its semantic identity.
 *
 * The in-page collector is SELF-CONTAINED (Playwright serializes its source):
 * no module-scope references. Named internal helpers rely on the `__name`
 * shim installed by `ensureCollectorShim` (tsx/esbuild keepNames pattern,
 * same as the browser recorder).
 */

export interface HitTestResult {
  tag: string;
  role: string | null;
  accessibleName: string | null;
  testId: string | null;
  id: string | null;
  name: string | null;
  type: string | null;
  placeholder: string | null;
  text: string | null;
  attributes: Record<string, string>;
  box: BoundingBox;
  inIframe: boolean;
}

export interface HitTestOptions {
  x: number;
  y: number;
  maxDepth?: number;
}

/**
 * In-page elementFromPoint collector. Serialized by Playwright — must not
 * reference anything outside itself.
 */
export function collectAtPoint(first: unknown): unknown {
  const options = first as HitTestOptions;
  const maxDepth = options.maxDepth ?? 5;

  function implicitRole(el: Element): string | null {
    const tag = el.tagName.toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "a") return el.hasAttribute("href") ? "link" : null;
    if (tag === "button") return "button";
    if (tag === "input") {
      if (type === "button" || type === "submit" || type === "reset" || type === "image") return "button";
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "range") return "slider";
      if (type === "number") return "spinbutton";
      if (type === "search") return "searchbox";
      return "textbox";
    }
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "img") return "img";
    if (tag === "canvas") return null;
    const explicit = el.getAttribute("role");
    return explicit !== null && explicit.trim() !== "" ? explicit.trim() : null;
  }

  function computeRole(el: Element): string | null {
    const explicit = el.getAttribute("role");
    if (explicit !== null && explicit.trim() !== "") return explicit.trim();
    return implicitRole(el);
  }

  function computeAccessibleName(el: Element): string | null {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const ariaLabel = el.getAttribute("aria-label");
    if (ariaLabel !== null && ariaLabel.trim() !== "") return ariaLabel.trim();
    const id = el.getAttribute("id");
    if (id !== null && id !== "" && win !== null) {
      try {
        const label = doc.querySelector('label[for="' + win.CSS.escape(id) + '"]');
        if (label !== null && label.textContent !== null && label.textContent.trim() !== "") {
          return label.textContent.trim();
        }
      } catch {
        // invalid id for CSS
      }
    }
    const wrapping = typeof el.closest === "function" ? el.closest("label") : null;
    if (wrapping !== null && wrapping.textContent !== null && wrapping.textContent.trim() !== "") {
      return wrapping.textContent.trim();
    }
    const title = el.getAttribute("title");
    if (title !== null && title.trim() !== "") return title.trim();
    const tag = el.tagName.toLowerCase();
    if (tag === "img") {
      const alt = el.getAttribute("alt");
      if (alt !== null && alt.trim() !== "") return alt.trim();
    }
    const placeholder = el.getAttribute("placeholder");
    if (placeholder !== null && placeholder.trim() !== "") return placeholder.trim();
    if (["button", "a", "summary", "h1", "h2", "h3", "h4", "h5", "h6"].indexOf(tag) !== -1) {
      const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
      if (text !== "") return text.length > 120 ? `${text.slice(0, 120)}…` : text;
    }
    return null;
  }

  function collectAttributes(el: Element): Record<string, string> {
    const result: Record<string, string> = {};
    const fixed = ["id", "name", "type", "placeholder", "href", "title", "alt", "role"];
    for (const attribute of fixed) {
      const value = el.getAttribute(attribute);
      if (value !== null) result[attribute] = value;
    }
    for (const attribute of Array.from(el.attributes)) {
      if (attribute.name.startsWith("data-") || attribute.name.startsWith("aria-")) {
        result[attribute.name] = attribute.value;
      }
    }
    return result;
  }

  function hitTest(doc: Document, x: number, y: number, offsetX: number, offsetY: number, depth: number): HitTestResult | null {
    if (depth > maxDepth) return null;
    const el = doc.elementFromPoint(x, y);
    if (el === null) return null;
    const tag = el.tagName.toLowerCase();

    if (tag === "iframe") {
      const frameRect = el.getBoundingClientRect();
      const absLeft = offsetX + frameRect.left;
      const absTop = offsetY + frameRect.top;
      const innerDoc = (el as HTMLIFrameElement).contentDocument;
      if (innerDoc === null) {
        // Cross-origin frame: the iframe element is the deepest reachable target.
        return {
          tag: "iframe",
          role: computeRole(el),
          accessibleName: computeAccessibleName(el),
          testId: el.getAttribute("data-testid"),
          id: el.getAttribute("id"),
          name: el.getAttribute("name"),
          type: null,
          placeholder: null,
          text: null,
          attributes: collectAttributes(el),
          box: { x: absLeft, y: absTop, width: frameRect.width, height: frameRect.height },
          inIframe: depth > 0,
        };
      }
      const localX = x - frameRect.left;
      const localY = y - frameRect.top;
      const inner = hitTest(innerDoc, localX, localY, absLeft, absTop, depth + 1);
      if (inner !== null) return inner;
      // Nothing hittable inside the frame: fall back to the iframe element.
      return {
        tag: "iframe",
        role: computeRole(el),
        accessibleName: computeAccessibleName(el),
        testId: el.getAttribute("data-testid"),
        id: el.getAttribute("id"),
        name: el.getAttribute("name"),
        type: null,
        placeholder: null,
        text: null,
        attributes: collectAttributes(el),
        box: { x: absLeft, y: absTop, width: frameRect.width, height: frameRect.height },
        inIframe: depth > 0,
      };
    }

    const rect = el.getBoundingClientRect();
    const text = (el.textContent ?? "").trim().replace(/\s+/g, " ");
    return {
      tag,
      role: computeRole(el),
      accessibleName: computeAccessibleName(el),
      testId: el.getAttribute("data-testid"),
      id: el.getAttribute("id"),
      name: el.getAttribute("name"),
      type: el.getAttribute("type"),
      placeholder: el.getAttribute("placeholder"),
      text: text === "" ? null : text.length > 160 ? `${text.slice(0, 160)}…` : text,
      attributes: collectAttributes(el),
      box: {
        x: offsetX + rect.left,
        y: offsetY + rect.top,
        width: rect.width,
        height: rect.height,
      },
      inIframe: depth > 0,
    };
  }

  return hitTest(document, options.x, options.y, 0, 0, 0);
}

/**
 * Finds the DOM element at a client point (walking iframes) and returns its
 * semantic identity. Returns null when nothing is hittable at that point.
 */
export async function elementAtPoint(page: Page, point: Point, maxDepth = 5): Promise<GroundedDomElement | null> {
  await ensureCollectorShim(page);
  const result = (await page.evaluate(collectAtPoint, { x: point.x, y: point.y, maxDepth })) as HitTestResult | null;
  if (result === null) return null;
  return {
    tag: result.tag,
    role: result.role,
    accessibleName: result.accessibleName,
    testId: result.testId,
    id: result.id,
    name: result.name,
    type: result.type,
    placeholder: result.placeholder,
    text: result.text,
    attributes: result.attributes,
    box: result.box,
    inIframe: result.inIframe,
  };
}
