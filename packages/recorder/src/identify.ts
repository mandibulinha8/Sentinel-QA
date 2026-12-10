import type { LocatedCandidate, LocatorCandidate } from "@sentinelqa/elements";
import { isValidLogicalId } from "@sentinelqa/elements";
import type { RecordedElement } from "@sentinelqa/browser";
import type { IdentifiedTarget } from "./types.js";

/**
 * Semantic identification for recorded elements (instructions §12, ADR-0006).
 *
 * Pure, deterministic functions: given the raw semantic snapshot captured in
 * the page, propose a logical id and strict-priority locator candidates
 * (testid > role > label > id > semantic attribute). Validation against the
 * live page (uniqueness/identity) happens elsewhere (browser package); this
 * module only proposes.
 */

/** Stable identity key used to coalesce repeated edits of the same field. */
export function stableKey(element: RecordedElement): string {
  if (element.testId !== null && element.testId !== "") return `testid:${element.testId}`;
  if (element.id !== null && element.id !== "") return `id:${element.id}`;
  if (element.name !== null && element.name !== "") return `name:${element.name}:${element.type ?? ""}`;
  if (element.role !== null && element.accessibleName !== null) return `role:${element.role}:${element.accessibleName}`;
  return `elem:${element.tag}:${element.type ?? ""}:${element.accessibleName ?? ""}`;
}

/** Lowercase snake-ish slug suitable as a logical-id segment. */
export function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  if (slug === "") return "element";
  return /^[0-9]/.test(slug) ? `el_${slug}` : slug;
}

/** Derive a proposed logical id from the element's semantic identity. */
export function deriveLogicalId(element: RecordedElement, namespace?: string): string {
  // A well-formed data-testid is already a namespaced, stable logical id.
  if (element.testId !== null && element.testId !== "" && isValidLogicalId(element.testId)) {
    return element.testId;
  }
  let segment: string;
  if (element.name !== null && element.name !== "" && isValidLogicalId(element.name)) {
    segment = element.name;
  } else if (element.accessibleName !== null && element.accessibleName !== "") {
    segment = slugify(element.accessibleName);
  } else if (element.placeholder !== null && element.placeholder !== "") {
    segment = slugify(element.placeholder);
  } else {
    segment = slugify(`${element.role ?? element.tag}${element.type ?? ""}`);
  }
  if (namespace !== undefined && namespace !== "" && isValidLogicalId(namespace)) {
    return `${namespace}.${segment}`;
  }
  return segment;
}

/** Build strict-priority locator candidates from the semantic snapshot. */
export function buildCandidates(element: RecordedElement): LocatedCandidate[] {
  const candidates: LocatedCandidate[] = [];
  const push = (candidate: LocatorCandidate): void => {
    candidates.push({ candidate, meta: { rank: 0, source: "recorder" } });
  };

  // 1. testid (strongest, app-controlled)
  if (element.testId !== null && element.testId !== "") {
    push({ strategy: "testid", value: element.testId });
  }
  // 2. role + accessible name
  if (element.role !== null && element.accessibleName !== null && element.accessibleName !== "") {
    push({ strategy: "role", value: { role: element.role, name: element.accessibleName, exact: true } });
  }
  // 3. label text (form fields with an associated label)
  if (element.accessibleName !== null && element.accessibleName !== "" && ["textbox", "combobox", "checkbox", "radio", "spinbutton", "searchbox", "listbox"].includes(element.role ?? "")) {
    push({ strategy: "label", value: { text: element.accessibleName, exact: true } });
  }
  // 4. id (when it does not look generated/fragile — the policy still filters)
  if (element.id !== null && element.id !== "" && !/\d{4,}|[0-9a-f]{8,}/i.test(element.id)) {
    push({ strategy: "id", value: element.id });
  }
  // 5. semantic attribute (form field name)
  if (element.name !== null && element.name !== "") {
    push({ strategy: "attribute", value: { attribute: "name", value: element.name } });
  }
  return candidates;
}

/** Identify one recorded element: stable key + logical id + candidates. */
export function identifyElement(element: RecordedElement, namespace?: string): IdentifiedTarget {
  return {
    element,
    key: stableKey(element),
    logicalId: deriveLogicalId(element, namespace),
    candidates: buildCandidates(element),
  };
}

/**
 * True when a click on this element is focus-only noise: clicking a text
 * field does not carry semantic intent — the subsequent fill/change events
 * already record the interaction. Choice controls (checkbox/radio) are NOT
 * focus-only (their change event records the state), and neither are buttons,
 * links or other activatable elements.
 */
export function isFocusOnlyTarget(element: RecordedElement): boolean {
  const tag = element.tag.toLowerCase();
  if (tag === "select" || tag === "textarea") return true;
  if (tag === "input") {
    const type = (element.type ?? "text").toLowerCase();
    return !(type === "checkbox" || type === "radio" || type === "submit" || type === "button" || type === "reset");
  }
  const role = element.role ?? "";
  return ["textbox", "combobox", "searchbox", "spinbutton"].includes(role);
}
