import { describe, expect, it } from "vitest";
import { classifyFailure, classifyRunFailures } from "./index.js";
import type { FailureEvidence } from "./contracts.js";

/**
 * Failure classification tests (instructions §13.9): automation errors vs
 * functional bugs, with deterministic heuristics over real runner text.
 */

function evidence(error: string): FailureEvidence {
  return { testId: "TC-001", error, assertionFailure: false, locatorFailure: false };
}

describe("classifyFailure", () => {
  it("classifies assertion failures as functional regression", () => {
    const result = classifyFailure(
      evidence(
        "Error: expect(locator).toBeVisible failed\n\nLocator: locator('[data-testid=\"login.errorMessage\"]')\n" +
          "Call log:\n  - expecting visible\n  - waiting for locator(...)\n    10 × locator resolved to 0 elements",
      ),
    );
    // Assertion vocabulary wins over locator vocabulary: the actions completed
    // and the expectation did not hold → possible functional regression.
    expect(result.category).toBe("functional_regression");
    expect(result.evidence.assertionFailure).toBe(true);
    expect(result.explanation).toContain("FUNCTIONAL REGRESSION");
  });

  it("classifies plain locator failures (action steps) as locator changed", () => {
    const result = classifyFailure(
      evidence("Error: locator.click: Timeout 30000ms exceeded.\nCall log:\n  - waiting for locator('[data-testid=\"login.submit\"]')"),
    );
    expect(result.category).toBe("locator_changed");
    expect(result.evidence.locatorFailure).toBe(true);
  });

  it("classifies strict mode violations as locator changed", () => {
    const result = classifyFailure(evidence("Error: strict mode violation: locator('button') resolved to 3 elements"));
    expect(result.category).toBe("locator_changed");
  });

  it("classifies bare timeouts without locator/assertion vocabulary as timing", () => {
    const result = classifyFailure(evidence("Error: page.goto: Timeout 15000ms exceeded while navigating"));
    expect(result.category).toBe("timing");
  });

  it("classifies connection errors as environment", () => {
    const result = classifyFailure(evidence("Error: net::ERR_CONNECTION_REFUSED at http://127.0.0.1:9/"));
    expect(result.category).toBe("environment");
  });

  it("classifies unresolved templates as test data", () => {
    const result = classifyFailure(evidence("Error: Unresolved template references: {{login_email}}"));
    expect(result.category).toBe("test_data");
  });

  it("falls back to unknown for unrecognized errors", () => {
    const result = classifyFailure(evidence("Something completely unexpected happened"));
    expect(result.category).toBe("unknown");
  });
});

describe("classifyRunFailures", () => {
  it("classifies only failed results with errors and test ids", () => {
    const failures = classifyRunFailures([
      { testId: "TC-001", status: "passed", error: null },
      { testId: "TC-002", status: "failed", error: "expect(locator).toContainText failed" },
      { testId: null, status: "failed", error: "spec-level error" },
      { testId: "TC-003", status: "skipped", error: null },
    ]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.evidence.testId).toBe("TC-002");
    expect(failures[0]!.category).toBe("functional_regression");
  });
});
