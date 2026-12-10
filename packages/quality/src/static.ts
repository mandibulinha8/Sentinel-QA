import { collectElementReferences, testIrSchema, type Step, type TestIr } from "@sentinelqa/ir";
import { resolveLocator, type LocatedCandidate, type LocatorPolicy } from "@sentinelqa/elements";
import type { QualityCheck } from "./contracts.js";

/**
 * Static quality analysis (instructions §14): schema validation, assertion
 * analysis, hardcoded-sleep detection, duplicate tests and unnecessary steps.
 * Pure functions over the IR (+ generated source when available) — every
 * verdict carries real evidence, nothing is invented.
 */

const STATELESS_CHECKS = new Set(["visible", "hidden", "enabled", "disabled"]);
/** Timeout above which a wait approximates a hardcoded sleep (ms). */
const LARGE_TIMEOUT_MS = 20_000;
/** Patterns that constitute a hardcoded wait in generated source. */
const SLEEP_PATTERNS = [/waitForTimeout\s*\(/, /setTimeout\s*\(/, /\bsleep\s*\(/];

function check(id: string, category: QualityCheck["category"], name: string, status: QualityCheck["status"], detail: string, extra: Partial<QualityCheck> = {}): QualityCheck {
  return { id, category, name, status, detail, ...extra };
}

// ---------------------------------------------------------------------------
// Schema validation
// ---------------------------------------------------------------------------

export function analyzeSchema(tests: readonly unknown[]): QualityCheck[] {
  const invalid: string[] = [];
  for (const test of tests) {
    const result = testIrSchema.safeParse(test);
    if (!result.success) {
      const id = typeof test === "object" && test !== null && typeof (test as { id?: unknown }).id === "string"
        ? (test as { id: string }).id
        : "(unknown)";
      invalid.push(id);
    }
  }
  return [
    check(
      "schema",
      "schema",
      "IR schema validation",
      invalid.length === 0 ? "pass" : "fail",
      invalid.length === 0 ? `All ${tests.length} test(s) validate against the IR schema` : `Invalid IR: ${invalid.join(", ")}`,
      { testIds: invalid },
    ),
  ];
}

// ---------------------------------------------------------------------------
// Assertion analysis (weak assertions + tests without expectations)
// ---------------------------------------------------------------------------

export function analyzeAssertions(tests: readonly TestIr[]): QualityCheck[] {
  const noAssertions: string[] = [];
  const weakAssertions: string[] = [];
  for (const test of tests) {
    const asserts = test.steps.filter((step): step is Extract<Step, { kind: "assert" }> => step.kind === "assert");
    if (asserts.length === 0) {
      noAssertions.push(test.id);
      continue;
    }
    // Weak: every assertion is a stateless visibility/state check with no
    // content/value expectation — it passes on almost any render.
    const allWeak = asserts.every((step) => STATELESS_CHECKS.has(step.check));
    if (allWeak) weakAssertions.push(test.id);
  }
  return [
    check(
      "assertions-none",
      "assertion",
      "Tests have at least one assertion",
      noAssertions.length === 0 ? "pass" : "fail",
      noAssertions.length === 0 ? "Every test carries an assertion" : `Tests without assertions: ${noAssertions.join(", ")}`,
      { testIds: noAssertions },
    ),
    check(
      "assertions-weak",
      "assertion",
      "Assertions verify content/values (not only state)",
      weakAssertions.length === 0 ? "pass" : "warn",
      weakAssertions.length === 0
        ? "No weak (stateless-only) assertions"
        : `Weak assertions (only visible/hidden/enabled/disabled): ${weakAssertions.join(", ")}`,
      { testIds: weakAssertions },
    ),
  ];
}

// ---------------------------------------------------------------------------
// Hardcoded sleep detection (generated source + oversized IR timeouts)
// ---------------------------------------------------------------------------

export function analyzeSleeps(tests: readonly TestIr[], sources: Record<string, string> = {}): QualityCheck[] {
  const inSource: string[] = [];
  for (const [testId, source] of Object.entries(sources)) {
    if (SLEEP_PATTERNS.some((pattern) => pattern.test(source))) inSource.push(testId);
  }
  const oversized: string[] = [];
  for (const test of tests) {
    const walk = (steps: readonly Step[]): void => {
      for (const step of steps) {
        if ((step.kind === "waitFor" || step.kind === "assert") && step.timeoutMs !== undefined && step.timeoutMs > LARGE_TIMEOUT_MS) {
          oversized.push(test.id);
        }
        if (step.kind === "if") {
          walk(step.then);
          walk(step.else ?? []);
        }
      }
    };
    walk(test.steps);
  }
  const affected = [...new Set([...inSource, ...oversized])];
  return [
    check(
      "sleeps",
      "static",
      "No hardcoded sleeps / oversized waits",
      affected.length === 0 ? "pass" : "warn",
      affected.length === 0
        ? "No waitForTimeout/setTimeout/sleep in generated source; no oversized IR timeouts"
        : `Hardcoded-wait indicators in: ${affected.join(", ")}`,
      { testIds: affected },
    ),
  ];
}

// ---------------------------------------------------------------------------
// Duplicate tests (identical step sequences)
// ---------------------------------------------------------------------------

function stepSignature(steps: readonly Step[]): string {
  return JSON.stringify(steps.map((step) => ({ ...step, timeoutMs: undefined })));
}

export function analyzeDuplicates(tests: readonly TestIr[]): QualityCheck[] {
  const bySignature = new Map<string, string[]>();
  for (const test of tests) {
    const signature = stepSignature(test.steps);
    const group = bySignature.get(signature);
    if (group === undefined) bySignature.set(signature, [test.id]);
    else group.push(test.id);
  }
  const duplicates = [...bySignature.values()].filter((group) => group.length >= 2);
  return [
    check(
      "duplicates",
      "static",
      "No duplicated test sequences",
      duplicates.length === 0 ? "pass" : "warn",
      duplicates.length === 0 ? "No two tests share an identical step sequence" : `Duplicate groups: ${duplicates.map((g) => g.join("+")).join(", ")}`,
      { testIds: duplicates.flat() },
    ),
  ];
}

// ---------------------------------------------------------------------------
// Unnecessary steps (consecutive duplicates, redundant navigation)
// ---------------------------------------------------------------------------

function stepKey(step: Step): string {
  const target =
    "element" in step && typeof step.element === "string"
      ? step.element
      : "target" in step && typeof step.target === "string"
        ? step.target
        : "";
  return `${step.kind}:${target}`;
}

export function analyzeUnnecessarySteps(tests: readonly TestIr[]): QualityCheck[] {
  const redundant: string[] = [];
  for (const test of tests) {
    const keys = test.steps.map(stepKey);
    let hasConsecutiveDuplicate = false;
    for (let index = 1; index < keys.length; index++) {
      if (keys[index] === keys[index - 1] && keys[index] !== ":") {
        hasConsecutiveDuplicate = true;
        break;
      }
    }
    if (hasConsecutiveDuplicate) redundant.push(test.id);
  }
  return [
    check(
      "unnecessary-steps",
      "static",
      "No redundant consecutive steps",
      redundant.length === 0 ? "pass" : "warn",
      redundant.length === 0 ? "No consecutive duplicate steps" : `Redundant steps in: ${redundant.join(", ")}`,
      { testIds: redundant },
    ),
  ];
}

// ---------------------------------------------------------------------------
// Locator validation (references resolve against the registry + policy)
// ---------------------------------------------------------------------------

export interface LocatorValidationInput {
  tests: readonly TestIr[];
  /** logicalId → located candidates (Element Registry subset). */
  elements: Map<string, readonly LocatedCandidate[]>;
  policy: LocatorPolicy;
}

export function analyzeLocators(input: LocatorValidationInput): QualityCheck[] {
  const unknown: string[] = [];
  const unresolvable: string[] = [];
  const ambiguous: string[] = [];
  for (const test of input.tests) {
    const refs = [...new Set(collectElementReferences(test.steps))];
    for (const ref of refs) {
      const candidates = input.elements.get(ref);
      if (candidates === undefined) {
        unknown.push(test.id);
        continue;
      }
      try {
        const resolution = resolveLocator(candidates, input.policy);
        if (resolution.status === "unresolvable") unresolvable.push(test.id);
        else if (resolution.status === "ambiguous") ambiguous.push(test.id);
      } catch {
        // ambiguityPolicy "fail" throws on ties: the element cannot resolve
        // without human intervention — treat as ambiguous.
        ambiguous.push(test.id);
      }
    }
  }
  const uniq = (ids: string[]): string[] => [...new Set(ids)];
  return [
    check(
      "locator-known",
      "locator",
      "Element references exist in the registry",
      unknown.length === 0 ? "pass" : "fail",
      unknown.length === 0 ? "All referenced elements are registered" : `Unknown elements in: ${uniq(unknown).join(", ")}`,
      { testIds: uniq(unknown) },
    ),
    check(
      "locator-resolvable",
      "locator",
      "Element candidates resolve under policy",
      unresolvable.length === 0 ? "pass" : "fail",
      unresolvable.length === 0 ? "All candidates resolve deterministically" : `Unresolvable elements in: ${uniq(unresolvable).join(", ")}`,
      { testIds: uniq(unresolvable) },
    ),
    check(
      "locator-unambiguous",
      "locator",
      "Element resolution is unambiguous",
      ambiguous.length === 0 ? "pass" : "warn",
      ambiguous.length === 0 ? "No ambiguous resolutions" : `Ambiguous elements in: ${uniq(ambiguous).join(", ")}`,
      { testIds: uniq(ambiguous) },
    ),
  ];
}

/** Runs every pure static analysis and returns the aggregated checks. */
export interface StaticAnalysisInput {
  tests: readonly TestIr[];
  sources?: Record<string, string>;
  locator?: LocatorValidationInput;
  /**
   * Raw documents for the schema check (may include invalid IRs). When given,
   * the schema analysis validates THESE instead of `tests` — invalid documents
   * are flagged with real evidence instead of silently disappearing.
   */
  schemaInputs?: readonly unknown[];
}

export function runStaticAnalysis(input: StaticAnalysisInput): QualityCheck[] {
  const checks: QualityCheck[] = [];
  checks.push(...analyzeSchema(input.schemaInputs ?? input.tests));
  checks.push(...analyzeAssertions(input.tests));
  checks.push(...analyzeSleeps(input.tests, input.sources ?? {}));
  checks.push(...analyzeDuplicates(input.tests));
  checks.push(...analyzeUnnecessarySteps(input.tests));
  if (input.locator !== undefined) checks.push(...analyzeLocators(input.locator));
  return checks;
}
