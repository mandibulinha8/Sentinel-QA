import { describe, expect, it } from "vitest";
import { parseTestIr, type TestIr } from "@sentinelqa/ir";
import {
  assertCorrectionsSafe,
  classifyFailure,
  correctTestLoop,
  proposeCorrection,
  type CaseLike,
} from "./index.js";
import type { BuildContext, ClassifiedFailure } from "./contracts.js";

/**
 * Bounded correction tests (instructions §13.10): the correction loop may
 * ONLY adjust implementation details (timeouts) for timing failures.
 * Assertions, expected results and step semantics are immutable.
 */

const CONTEXT: BuildContext = {
  baseUrl: "http://127.0.0.1:9999/",
  elements: [
    { logicalId: "login.email", role: "textbox", accessibleName: "Email", description: null },
    { logicalId: "login.submit", role: "button", accessibleName: "Sign in", description: null },
    { logicalId: "login.errorMessage", role: "alert", accessibleName: null, description: null },
  ],
  pages: [],
  requirements: [],
};

function timingFailure(): ClassifiedFailure {
  return classifyFailure({
    testId: "TC-001",
    error: "Error: page.waitForTimeout-like stall: Timeout 7000ms exceeded while waiting",
    assertionFailure: false,
    locatorFailure: false,
  });
}

function functionalFailure(): ClassifiedFailure {
  return classifyFailure({
    testId: "TC-001",
    error: "expect(locator).toBeVisible failed",
    assertionFailure: true,
    locatorFailure: false,
  });
}

const CASE: CaseLike = {
  id: "TC-001",
  title: "Email: Not an email",
  description: "d",
  objective: "o",
  requirementIds: ["REQ-LOGIN"],
  preconditions: [],
  testData: [{ "login.email": "banana" }],
  steps: [{ order: 1, action: 'Enter banana in "Email" and submit the form.' }],
  expectedResults: [
    { description: "Rejected with a validation error.", provenance: { source: "documented" } },
  ],
  oracleMode: "requirement",
  priority: "high",
  risk: "high",
  confidence: 0.8,
};

function irWithWaits(): TestIr {
  return parseTestIr({
    schemaVersion: "1",
    id: "TC-001",
    name: "Email: Not an email",
    suite: "built",
    requirements: ["REQ-LOGIN"],
    priority: "high",
    tags: [],
    oracleMode: "requirement",
    variables: {},
    data: {},
    setup: [],
    steps: [
      { kind: "navigate", target: "/#/login" },
      { kind: "waitFor", element: "login.errorMessage", state: "visible" },
      { kind: "fill", element: "login.email", value: "banana" },
      { kind: "click", element: "login.submit" },
      {
        kind: "assert",
        target: { element: "login.errorMessage" },
        check: "visible",
        description: "Rejected with a validation error.",
        provenance: { source: "documented" },
      },
    ],
    teardown: [],
    metadata: { generatedBy: "ai" },
  });
}

describe("proposeCorrection", () => {
  it("refuses to correct non-timing failures", () => {
    expect(proposeCorrection(irWithWaits(), functionalFailure(), 1)).toBeNull();
  });

  it("raises waitFor/assert timeouts for timing failures (bounded)", () => {
    const proposal = proposeCorrection(irWithWaits(), timingFailure(), 1);
    expect(proposal).not.toBeNull();
    const { ir, changes } = proposal!;
    // Only the waitFor and assert steps gained/raised a timeout.
    expect(changes.map((change) => change.path)).toEqual(["steps.1.timeoutMs", "steps.4.timeoutMs"]);
    const waitFor = ir.steps[1]!;
    const assertStep = ir.steps[4]!;
    expect(waitFor.kind === "waitFor" && waitFor.timeoutMs).toBe(14_000);
    expect(assertStep.kind === "assert" && assertStep.timeoutMs).toBe(14_000);
  });

  it("attempt 2 doubles further but stays capped", () => {
    const proposal = proposeCorrection(irWithWaits(), timingFailure(), 2);
    expect(proposal).not.toBeNull();
    const waitFor = proposal!.ir.steps[1]!;
    expect(waitFor.kind === "waitFor" && waitFor.timeoutMs).toBe(28_000);
  });

  it("beyond MAX_CORRECTION_ATTEMPTS proposes nothing", async () => {
    const { MAX_CORRECTION_ATTEMPTS } = await import("./contracts.js");
    expect(proposeCorrection(irWithWaits(), timingFailure(), MAX_CORRECTION_ATTEMPTS + 1)).toBeNull();
  });

  it("assertion semantics survive every correction (immutable expectations)", () => {
    const original = irWithWaits();
    let current = original;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const proposal = proposeCorrection(current, timingFailure(), attempt);
      expect(proposal).not.toBeNull();
      current = proposal!.ir;
      const assertBefore = original.steps[4]!;
      const assertAfter = current.steps[4]!;
      expect(assertAfter.kind).toBe("assert");
      if (assertBefore.kind === "assert" && assertAfter.kind === "assert") {
        const { timeoutMs: _b, ...restBefore } = assertBefore;
        const { timeoutMs: _a, ...restAfter } = assertAfter;
        expect(restAfter).toEqual(restBefore); // check/target/provenance/description untouched
      }
    }
    assertCorrectionsSafe(original, current);
  });

  it("assertCorrectionsSafe rejects tampered corrections", () => {
    const original = irWithWaits();
    const tampered = parseTestIr({
      ...original,
      steps: original.steps.map((step, index) =>
        index === 4 && step.kind === "assert" ? { ...step, check: "hidden" } : step,
      ),
    });
    expect(() => assertCorrectionsSafe(original, tampered)).toThrow(/invariant/i);
  });
});

describe("correctTestLoop (orchestration)", () => {
  it("stops after resolution", async () => {
    const failure = timingFailure();
    let runs = 0;
    const result = await correctTestLoop(irWithWaits(), {
      execute: async () => {
        runs += 1;
        return { passed: runs >= 2, failures: runs >= 2 ? [] : [failure] };
      },
    });
    expect(runs).toBe(2); // initial + one correction re-run
    expect(result.resolved).toBe(true);
    expect(result.attempts).toHaveLength(1);
    assertCorrectionsSafe(irWithWaits(), result.ir);
  });

  it("gives up after bounded attempts", async () => {
    const failure = timingFailure();
    let runs = 0;
    const result = await correctTestLoop(irWithWaits(), {
      execute: async () => {
        runs += 1;
        return { passed: false, failures: [failure] };
      },
    });
    expect(runs).toBe(3); // initial + 2 correction attempts
    expect(result.resolved).toBe(false);
    expect(result.attempts).toHaveLength(2);
  });

  it("never corrects functional regressions", async () => {
    const failure = functionalFailure();
    let runs = 0;
    const result = await correctTestLoop(irWithWaits(), {
      execute: async () => {
        runs += 1;
        return { passed: false, failures: [failure] };
      },
    });
    expect(runs).toBe(1); // no correction proposed → no re-run
    expect(result.resolved).toBe(false);
    expect(result.attempts).toHaveLength(0);
    expect(result.ir).toEqual(irWithWaits());
  });
});
