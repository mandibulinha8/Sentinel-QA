import type { ClassifiedFailure, FailureCategory, FailureEvidence } from "./contracts.js";

/**
 * Failure classification (instructions §13.9): automation errors must be
 * told apart from possible functional bugs. Pure, deterministic heuristics
 * over the runner's real error text (phase 9 extends this with traces,
 * screenshots and DOM snapshots).
 *
 * Ordering rationale: an assertion failure is recognized BEFORE locator
 * vocabulary, because a failing web-first assertion (e.g. `toBeVisible`
 * timeout) also mentions "waiting for locator" in its call log. When an
 * assertion fails, every preceding action step completed — the app reached
 * the expectation point and behaved differently than documented, which is
 * the signature of a functional regression (not a broken locator).
 */

const EXPECT_VOCABULARY = [
  "expect(",
  "toBeVisible",
  "toBeHidden",
  "toBeEnabled",
  "toBeDisabled",
  "toContainText",
  "toHaveText",
  "toHaveCount",
  "toHaveAttribute",
  "toContain(",
  "toMatch(",
  "toBe(",
  "toBeDefined",
  "toBeTruthy",
  "AssertionError",
  "expected value",
];

const LOCATOR_VOCABULARY = ["waiting for locator", "resolved to 0 elements", "locator resolved to", "strict mode violation", "no element found"];

const TIMING_VOCABULARY = ["timeout", "timed out", "exceeded"];

const ENVIRONMENT_VOCABULARY = ["net::err_", "econnrefused", "err_connection", "navigation failed", "target page, context or browser has been closed", "browser has been closed"];

const TEST_DATA_VOCABULARY = ["unresolved template references", "testdata", "test data"];

function containsAny(haystack: string, needles: readonly string[]): boolean {
  return needles.some((needle) => haystack.includes(needle));
}

/** Classifies one runner failure into a category + justification. */
export function classifyFailure(evidence: FailureEvidence): ClassifiedFailure {
  const error = evidence.error.toLowerCase();

  if (containsAny(error, ENVIRONMENT_VOCABULARY)) {
    return {
      evidence,
      category: "environment",
      explanation: "Connection/navigation failure: the application or browser was unreachable. Not a test design problem.",
    };
  }

  if (containsAny(error, EXPECT_VOCABULARY)) {
    // Assertion failure: actions completed, the expectation did not hold.
    return {
      evidence: { ...evidence, assertionFailure: true },
      category: "functional_regression",
      explanation:
        "An assertion failed while all preceding actions completed: the application behaved differently " +
        "than the documented/approved expectation. This is a possible FUNCTIONAL REGRESSION, not an automation " +
        "error — expectations must never be weakened to make the test pass.",
    };
  }

  if (containsAny(error, LOCATOR_VOCABULARY)) {
    return {
      evidence: { ...evidence, locatorFailure: true },
      category: "locator_changed",
      explanation:
        "An element could not be located with the registered candidates: the UI structure likely changed " +
        "(locator changed). Self-healing is NOT applied during builds; repairs belong to maintenance.",
    };
  }

  if (containsAny(error, TIMING_VOCABULARY)) {
    return {
      evidence,
      category: "timing",
      explanation: "An action or navigation timed out without locator or assertion errors: a timing issue (slow app/settling).",
    };
  }

  if (containsAny(error, TEST_DATA_VOCABULARY)) {
    return {
      evidence,
      category: "test_data",
      explanation: "The failure references test data problems (unresolved templates/values).",
    };
  }

  return {
    evidence,
    category: "unknown",
    explanation: "The failure does not match any known automation/functional pattern; manual review required.",
  };
}

/** Classifies every failed result of a run. */
export function classifyRunFailures(
  results: Array<{ testId: string | null; status: string; error: string | null }>,
): ClassifiedFailure[] {
  return results
    .filter((result) => result.status === "failed" && result.error !== null && result.testId !== null)
    .map((result) =>
      classifyFailure({
        testId: result.testId!,
        error: result.error!,
        assertionFailure: false,
        locatorFailure: false,
      }),
    );
}

export type { FailureCategory };
