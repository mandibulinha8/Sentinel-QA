import { classifyFailure, type FailureCategory } from "@sentinelqa/builder";
import {
  MAINTENANCE_CATEGORIES,
  REPAIRABLE_CATEGORIES,
  type DiagnosisEvidence,
  type MaintenanceCategory,
  type MaintenanceDiagnosis,
} from "./contracts.js";

/**
 * Failure diagnosis (instructions §15): classifies a failure into the full
 * maintenance category list with evidence and a confidence level.
 *
 * Deterministic and evidence-driven: strong error-text patterns and explicit
 * signals (requirementChanged, run history) produce high confidence; weak or
 * absent signals degrade toward `unknown` with low confidence. The raw error
 * is ALWAYS retained in the evidence (the original failure is never hidden).
 */

const AUTHENTICATION_VOCABULARY = [
  "401",
  "403",
  "unauthorized",
  "forbidden",
  "authentication",
  "authenticate",
  "not authenticated",
  "session expired",
  "login failed",
  "invalid credentials",
  "please log in",
  "please sign in",
];

function containsAny(haystack: string, needles: readonly string[]): boolean {
  return needles.some((needle) => haystack.includes(needle));
}

/**
 * Playwright error messages embed a SOURCE CODE FRAME (numbered lines around
 * the failure) that can contain `expect(...)` calls from OTHER steps — which
 * pollutes keyword classification (a click timeout would look like an
 * assertion failure). For classification we strip those frame lines; the raw
 * error is always retained in the evidence (never hidden).
 */
export function stripCodeFrame(error: string): string {
  return error
    .split("\n")
    .filter((line) => !/^\s*>?\s*\d+\s*\|/.test(line) && !/^\s*\|\s*\^/.test(line))
    .join("\n");
}

/** Signals the element could not be located/waited for (locator change). */
const LOCATOR_WAIT_SIGNALS = ["waiting for getby", "resolved to 0 elements", "no element found", "strict mode violation"];
/** Signals a genuine assertion failure (the expectation itself did not hold). */
const ASSERTION_SIGNALS = ["expect(", "assertionerror", "assertion failed"];

/** Maps a builder category onto the maintenance category list. */
function toMaintenanceCategory(category: FailureCategory): MaintenanceCategory {
  // The builder has no "authentication"/"flaky"/"requirement_changed"; those are
  // detected before delegating. "automation_error" is not a maintenance
  // category — it degrades to "unknown" (needs manual review).
  if (category === "automation_error") return "unknown";
  return category as MaintenanceCategory;
}

/** History signal: the test produced BOTH passes and failures recently. */
function historyIsMixed(evidence: DiagnosisEvidence): boolean {
  const runs = evidence.previousRuns;
  if (runs == null || runs.length < 2) return false;
  const passed = runs.some((run) => run.status === "passed");
  const failed = runs.some((run) => run.status === "failed");
  return passed && failed;
}

/** Confidence for a diagnosis, derived from the strength of the evidence. */
function confidenceFor(category: MaintenanceCategory, evidence: DiagnosisEvidence): number {
  switch (category) {
    case "environment":
      return 0.9; // connection/navigation failure is unambiguous
    case "authentication":
      return 0.9; // explicit auth vocabulary
    case "requirement_changed":
      return evidence.requirementChanged === true ? 0.9 : 0.5;
    case "functional_regression":
      return evidence.assertionFailure ? 0.85 : 0.6;
    case "locator_changed":
      return evidence.locatorFailure ? 0.8 : 0.55;
    case "timing":
      return 0.7;
    case "test_data":
      return 0.7;
    case "flaky":
      return historyIsMixed(evidence) ? 0.6 : 0.3;
    case "unknown":
      return 0.3;
    default:
      return 0.3;
  }
}

/**
 * Diagnoses one failure. Returns the category, confidence, explanation and
 * whether a controlled self-healing proposal is possible.
 */
export function diagnoseFailure(evidence: DiagnosisEvidence): MaintenanceDiagnosis {
  // Classification runs on the error WITHOUT the source code frame (which can
  // carry `expect(...)` from unrelated steps); the raw error stays in evidence.
  const message = stripCodeFrame(evidence.error);
  const error = message.toLowerCase();

  // 1. Authentication failures (explicit auth vocabulary) — checked before the
  //    generic patterns because an auth failure often surfaces as a navigation
  //    or assertion problem downstream.
  if (containsAny(error, AUTHENTICATION_VOCABULARY)) {
    const category: MaintenanceCategory = "authentication";
    return {
      testId: evidence.testId,
      category,
      confidence: confidenceFor(category, evidence),
      explanation:
        "The failure references authentication/authorization (401/403, session, login). The test credentials " +
        "or session handling is the likely cause — not the application under test. No self-healing is applied.",
      evidence,
      repairable: REPAIRABLE_CATEGORIES.includes(category),
    };
  }

  // 2. Requirement changed (explicit signal from the knowledge base).
  if (evidence.requirementChanged === true) {
    const category: MaintenanceCategory = "requirement_changed";
    return {
      testId: evidence.testId,
      category,
      confidence: confidenceFor(category, evidence),
      explanation:
        "The requirement associated with this test changed since it was built. The expectation may no longer be " +
        "valid — this needs a human decision (update the requirement/case), never an automatic assertion edit.",
      evidence,
      repairable: REPAIRABLE_CATEGORIES.includes(category),
    };
  }

  // 3. Locator-change pre-check: the element could not be located/waited for
  //    (e.g. `waiting for getByTestId(...)`) and this is NOT an assertion
  //    failure → the UI structure likely changed. Checked before delegating so
  //    a click-timeout on a missing element is not mistaken for a functional
  //    regression (the builder would otherwise see code-frame noise).
  const hasAssertion = containsAny(error, ASSERTION_SIGNALS);
  const hasLocatorWait = containsAny(error, LOCATOR_WAIT_SIGNALS);
  if (hasLocatorWait && !hasAssertion) {
    const category: MaintenanceCategory = "locator_changed";
    return {
      testId: evidence.testId,
      category,
      confidence: 0.8,
      explanation:
        "An element could not be located/waited for (its locator wait timed out or resolved to nothing): the UI " +
        "structure likely changed (locator changed). Self-healing proposes updated Element Registry candidates — " +
        "the test IR and its assertions are never modified.",
      evidence: { ...evidence, locatorFailure: true },
      repairable: REPAIRABLE_CATEGORIES.includes(category),
    };
  }

  // 4. Delegate the remaining patterns to the builder classifier (which knows
  //    environment/functional_regression/locator_changed/timing/test_data).
  const base = classifyFailure({
    testId: evidence.testId,
    error: message,
    assertionFailure: evidence.assertionFailure,
    locatorFailure: evidence.locatorFailure,
  });
  let category = toMaintenanceCategory(base.category);

  // 5. Flaky refinement: intermittent outcomes in history without a strong
  //    functional/locator signal suggest flakiness (needs confirmation).
  const strongSignal = category === "functional_regression" || category === "locator_changed";
  if (!strongSignal && historyIsMixed(evidence)) {
    category = "flaky";
  }

  return {
    testId: evidence.testId,
    category,
    confidence: confidenceFor(category, evidence),
    explanation: base.explanation,
    evidence,
    repairable: REPAIRABLE_CATEGORIES.includes(category),
  };
}

/** True when the category is part of the maintenance vocabulary. */
export function isMaintenanceCategory(value: string): value is MaintenanceCategory {
  return (MAINTENANCE_CATEGORIES as readonly string[]).includes(value);
}
