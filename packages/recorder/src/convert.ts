import { newId, nowIso } from "@sentinelqa/core";
import type { ElementInput } from "@sentinelqa/compiler";
import type { RecordedElement } from "@sentinelqa/browser";
import type { Flow, Step, TestIr } from "@sentinelqa/ir";
import type { IdentifiedTarget, Recording, RecordedAction } from "./types.js";

/**
 * Recording → Test IR conversion (instructions §12, ADR-0003).
 *
 * Deterministic: actions map 1:1 to IR steps referencing element logical ids.
 * Assertions are `observed` only (what the recording actually showed — never
 * invented); explicit/manual assertions are added later during review. Repeated
 * action subsequences are extracted as reusable, parameterized flows.
 */

export interface ConvertOptions {
  /** Stable test id (e.g. "REC-001"). */
  testId: string;
  testName: string;
  /** Suite folder name (lowercase, dashes). */
  suite: string;
  recording: Recording;
  /** Optional correlation id for traceability. */
  correlationId?: string;
}

export interface ConversionResult {
  test: TestIr;
  elements: ElementInput[];
  flows: Flow[];
  /** Raw semantic evidence per registered element (for registry/KB provenance). */
  elementEvidence: ElementEvidence[];
  /** Non-fatal warnings (unidentifiable elements, weak oracles, …). */
  diagnostics: string[];
}

/** Semantic evidence captured for one registered element. */
export interface ElementEvidence {
  logicalId: string;
  element: RecordedElement;
  /** URL where the element was first seen during the recording (if known). */
  url: string | null;
}

/** Normalized signature for repeated-subsequence detection (values ignored). */
function signatureOf(action: RecordedAction, logicalIdOf: Map<string, string>): string {
  switch (action.kind) {
    case "navigate":
      return "navigate";
    case "submit":
      return "submit";
    case "click":
      return `click:${logicalIdOf.get(action.target.key) ?? action.target.logicalId}`;
    case "fill":
      return `fill:${logicalIdOf.get(action.target.key) ?? action.target.logicalId}`;
    case "select":
      return `select:${logicalIdOf.get(action.target.key) ?? action.target.logicalId}`;
    case "check":
      return `check:${logicalIdOf.get(action.target.key) ?? action.target.logicalId}`;
  }
}

/**
 * Finds the longest contiguous subsequence (len ≥ 2) occurring at ≥ 2
 * NON-OVERLAPPING offsets. Lengths are scanned from longest to shortest, so
 * the first hit is the longest (and earliest start at that length).
 * Recordings are short, so the O(n^3) worst case is acceptable.
 */
function findRepeatedSubsequence(signatures: readonly string[]): { start: number; length: number } | null {
  const n = signatures.length;
  for (let length = n; length >= 2; length--) {
    for (let start = 0; start + length < n; start++) {
      const candidate = signatures.slice(start, start + length).join("|");
      // Non-overlapping: the next occurrence must start after this window ends.
      for (let other = start + length; other + length <= n; other++) {
        if (signatures.slice(other, other + length).join("|") === candidate) {
          return { start, length };
        }
      }
    }
  }
  return null;
}

/**
 * Navigation noise folding (§12: "ignorar ruido"): in SPAs the URL change
 * recorded after a click/submit/check/select is the transition CAUSED by that
 * action — replaying it as a separate `goto` would reload the page and lose
 * SPA state. Consecutive navigates collapse to the settled URL; a navigate
 * after a fill is kept (nothing else expresses it).
 */
const TRANSITION_CAUSING_KINDS = new Set(["click", "submit", "check", "select"]);

export function foldNavigationNoise(actions: readonly RecordedAction[]): RecordedAction[] {
  const result: RecordedAction[] = [];
  for (const action of actions) {
    if (action.kind !== "navigate") {
      result.push(action);
      continue;
    }
    const previous = result[result.length - 1];
    if (previous === undefined) {
      result.push(action); // leading navigate: the recording's starting point
      continue;
    }
    if (previous.kind === "navigate") {
      result[result.length - 1] = action; // collapse consecutive navigates
      continue;
    }
    if (TRANSITION_CAUSING_KINDS.has(previous.kind)) continue; // caused transition
    result.push(action); // navigate after fill: keep
  }
  return result;
}

export function convertRecording(options: ConvertOptions): ConversionResult {
  const { recording } = options;
  const diagnostics: string[] = [];
  // `submit` events produce no executable step (the triggering click already
  // covers them) and their signature is positionally ambiguous, so they are
  // excluded from structure detection. Navigation noise is then folded (see
  // foldNavigationNoise); the effective sequence drives signatures, flow
  // detection and steps. Evidence/URL tracking below uses it too.
  const structuralActions = recording.actions.filter((action) => action.kind !== "submit");
  const effectiveActions = foldNavigationNoise(structuralActions);

  // 1. Collect unique element targets (by stable key), preserving first-seen
  // order, plus the URL each element was first seen on (for KB provenance).
  const targetsByKey = new Map<string, IdentifiedTarget>();
  const urlByKey = new Map<string, string>();
  let currentUrl: string | null = null;
  for (const action of effectiveActions) {
    if (action.kind === "navigate") {
      currentUrl = action.url;
      continue;
    }
    if (action.kind === "submit") continue;
    if (!targetsByKey.has(action.target.key)) {
      targetsByKey.set(action.target.key, action.target);
      if (currentUrl !== null) urlByKey.set(action.target.key, currentUrl);
    }
  }

  // 2. Assign unique logical ids (dedupe collisions with numeric suffixes).
  const usedLogicalIds = new Set<string>();
  const logicalIdByKey = new Map<string, string>();
  for (const [key, target] of targetsByKey) {
    let logicalId = target.logicalId;
    let suffix = 2;
    while (usedLogicalIds.has(logicalId)) {
      const dot = logicalId.lastIndexOf(".");
      const base = dot === -1 ? logicalId : logicalId.slice(0, dot);
      const tail = dot === -1 ? "" : logicalId.slice(dot);
      logicalId = `${base}_${suffix}${tail}`;
      suffix += 1;
    }
    usedLogicalIds.add(logicalId);
    logicalIdByKey.set(key, logicalId);
  }

  // 3. Detect a reusable flow (longest repeated subsequence) before building steps.
  const signatures = effectiveActions.map((action) => signatureOf(action, logicalIdByKey));
  const repeated = findRepeatedSubsequence(signatures);
  const flows: Flow[] = [];
  // stepOverrides[index] replaces an action with a runFlow step (when extracted).
  const stepOverrides = new Map<number, Step>();
  // Indices fully covered by an occurrence range (only the range start emits
  // the runFlow step; the rest are skipped).
  const covered = new Set<number>();

  if (repeated !== null) {
    const flowId = `flow-${recording.recordingId.slice(4, 12)}`;
    const flowActions = effectiveActions.slice(repeated.start, repeated.start + repeated.length);
    // Collect all occurrences to find parameterizable values.
    const occurrences: RecordedAction[][] = [];
    for (let other = repeated.start + repeated.length; other + repeated.length <= effectiveActions.length; other++) {
      const slice = effectiveActions.slice(other, other + repeated.length);
      if (slice.map((a, i) => signatureOf(a, logicalIdByKey)).join("|") === flowActions.map((a, i) => signatureOf(a, logicalIdByKey)).join("|")) {
        occurrences.push(slice);
      }
    }
    const allOccurrences = [flowActions, ...occurrences];

    // Parameterize fill/select values that differ across occurrences.
    const params: string[] = [];
    const paramForCell = new Map<string, string>(); // `${cellIndex}` -> paramName
    flowActions.forEach((action, cellIndex) => {
      if (action.kind !== "fill" && action.kind !== "select") return;
      const values = allOccurrences.map((occ) => {
        const other = occ[cellIndex];
        return other !== undefined && (other.kind === "fill" || other.kind === "select") ? other.value : action.value;
      });
      const distinct = new Set(values);
      if (distinct.size > 1) {
        const logicalId = logicalIdByKey.get(action.target.key) ?? action.target.logicalId;
        const baseName = logicalId.split(".").pop() ?? "value";
        let paramName = baseName;
        let p = 2;
        while (params.includes(paramName)) paramName = `${baseName}${p++}`;
        params.push(paramName);
        paramForCell.set(String(cellIndex), paramName);
      }
    });

    const flowSteps: Step[] = [];
    flowActions.forEach((action, cellIndex) => {
      const step = actionToStep(action, logicalIdByKey, paramForCell.get(String(cellIndex)));
      if (step !== null) flowSteps.push(step);
    });
    flows.push({
      id: flowId,
      name: `Reusable flow from ${options.testName}`,
      description: `Extracted from repeated actions in recording ${recording.recordingId}.`,
      params,
      steps: flowSteps,
    });

    // Replace every occurrence with a runFlow step carrying that occurrence's values.
    const replaceAt = (index: number, occurrence: RecordedAction[]): void => {
      const withValues: Record<string, unknown> = {};
      occurrence.forEach((action, cellIndex) => {
        const paramName = paramForCell.get(String(cellIndex));
        if (paramName !== undefined && (action.kind === "fill" || action.kind === "select")) {
          withValues[paramName] = action.value;
        }
      });
      stepOverrides.set(index, { kind: "runFlow", flow: flowId, ...(params.length > 0 ? { with: withValues } : {}) });
      for (let k = 1; k < repeated.length; k++) covered.add(index + k);
    };
    replaceAt(repeated.start, flowActions);
    for (const occurrence of occurrences) {
      const idx = effectiveActions.indexOf(occurrence[0]!);
      if (idx !== -1) replaceAt(idx, occurrence);
    }
  }

  // 4. Build steps (skipping indices covered by extracted flow ranges).
  const steps: Step[] = [];
  for (let index = 0; index < effectiveActions.length; index++) {
    if (covered.has(index)) continue;
    const override = stepOverrides.get(index);
    if (override !== undefined) {
      steps.push(override);
      continue;
    }
    const action = effectiveActions[index]!;
    const step = actionToStep(action, logicalIdByKey);
    if (step !== null) steps.push(step);
  }

  if (steps.length === 0) {
    diagnostics.push("recording produced no executable steps");
    steps.push({ kind: "navigate", target: "/" });
  }

  // 5. Observed oracle: assert the final URL fragment the recording actually reached.
  const finalUrl = recording.pages[recording.pages.length - 1];
  const startUrl = recording.pages[0];
  if (finalUrl !== undefined && finalUrl !== startUrl) {
    const fragment = urlFragment(finalUrl);
    if (fragment !== null) {
      steps.push({
        kind: "assert",
        target: { url: true },
        check: "contains",
        expected: fragment,
        description: "Final page reached during recording",
        provenance: { source: "observed", note: `Observed at recording ${recording.recordingId}` },
      });
    }
  } else {
    diagnostics.push("no navigation observed; the test has no oracle yet — add explicit assertions during review");
  }

  // 6. Elements for the registry (evidence = strict candidates, source recorder).
  const elements: ElementInput[] = [];
  const elementEvidence: ElementEvidence[] = [];
  for (const [key, target] of targetsByKey) {
    const logicalId = logicalIdByKey.get(key) ?? target.logicalId;
    if (target.candidates.length === 0) {
      diagnostics.push(`element "${logicalId}" has no strict locator candidate — needs manual review`);
    }
    elements.push({
      logicalId,
      description: target.element.accessibleName ?? target.element.name ?? logicalId,
      candidates: target.candidates,
    });
    elementEvidence.push({
      logicalId,
      element: target.element,
      url: urlByKey.get(key) ?? null,
    });
  }

  const test: TestIr = {
    schemaVersion: "1",
    id: options.testId,
    name: options.testName,
    suite: options.suite,
    requirements: [],
    priority: "medium",
    tags: ["recorded"],
    oracleMode: "characterization",
    variables: {},
    data: {},
    setup: [],
    steps,
    teardown: [],
    metadata: {
      generatedBy: "recorder",
      recordingId: recording.recordingId,
      ...(options.correlationId !== undefined ? { correlationId: options.correlationId } : {}),
    },
  };

  return { test, elements, flows, elementEvidence, diagnostics };
}

/** Maps one recorded action to an IR step (null when it carries no step). */
function actionToStep(
  action: RecordedAction,
  logicalIdByKey: Map<string, string>,
  valueParam?: string,
): Step | null {
  const logicalId = action.kind !== "navigate" && action.kind !== "submit" ? (logicalIdByKey.get(action.target.key) ?? action.target.logicalId) : "";
  switch (action.kind) {
    case "navigate":
      return { kind: "navigate", target: urlPathname(action.url) };
    case "click":
      return { kind: "click", element: logicalId };
    case "fill":
      return { kind: "fill", element: logicalId, value: valueParam !== undefined ? `{{${valueParam}}}` : action.value };
    case "select":
      return { kind: "select", element: logicalId, value: valueParam !== undefined ? `{{${valueParam}}}` : action.value };
    case "check":
      return action.checked ? { kind: "check", element: logicalId } : { kind: "uncheck", element: logicalId };
    case "submit":
      // Form submission is covered by the submit-button click step; the submit
      // event only feeds parameterization. No standalone step.
      return null;
  }
}

/** Relative, baseUrl-resolvable target for a recorded URL (pathname + hash). */
function urlPathname(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "" ? "/" : parsed.pathname;
    return path + parsed.hash;
  } catch {
    return url;
  }
}

/** The most specific, environment-independent URL fragment (hash or pathname). */
function urlFragment(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hash !== "" && parsed.hash !== "#") return parsed.hash;
    if (parsed.pathname !== "" && parsed.pathname !== "/") return parsed.pathname;
    return null;
  } catch {
    return null;
  }
}

// Re-exported for callers that generate ids/timestamps alongside conversion.
export { newId, nowIso };
