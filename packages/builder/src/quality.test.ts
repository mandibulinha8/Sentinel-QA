import { describe, expect, it } from "vitest";
import { parseTestIr, type TestIr } from "@sentinelqa/ir";
import { evaluateTestQuality } from "./index.js";

/**
 * Basic quality evaluation tests (instructions §13.11, phase-6 starter).
 */

function baseIr(steps: TestIr["steps"]): TestIr {
  return parseTestIr({
    schemaVersion: "1",
    id: "TC-001",
    name: "t",
    suite: "built",
    requirements: [],
    priority: "medium",
    tags: [],
    oracleMode: "requirement",
    variables: {},
    data: {},
    setup: [],
    steps,
    teardown: [],
    metadata: { generatedBy: "ai" },
  });
}

describe("evaluateTestQuality", () => {
  it("flags tests without assertions", () => {
    const report = evaluateTestQuality(
      baseIr([
        { kind: "navigate", target: "/#/login" },
        { kind: "fill", element: "login.email", value: "a@x.com" },
      ]),
      { knownElements: ["login.email"] },
    );
    expect(report.issues.some((issue) => issue.severity === "error" && issue.message.includes("no assertions"))).toBe(true);
    expect(report.score).toBeLessThan(1);
  });

  it("flags unresolved element references", () => {
    const report = evaluateTestQuality(
      baseIr([
        { kind: "navigate", target: "/#/login" },
        {
          kind: "assert",
          target: { element: "ghost.element" },
          check: "visible",
          provenance: { source: "documented" },
        },
      ]),
      { knownElements: ["login.email"] },
    );
    expect(report.issues.some((issue) => issue.severity === "error" && issue.message.includes("ghost.element"))).toBe(true);
  });

  it("flags weak (stateless-only) assertions", () => {
    const report = evaluateTestQuality(
      baseIr([
        {
          kind: "assert",
          target: { element: "login.errorMessage" },
          check: "visible",
          provenance: { source: "documented" },
        },
      ]),
      { knownElements: ["login.errorMessage"] },
    );
    expect(report.issues.some((issue) => issue.severity === "warning" && issue.message.includes("weak"))).toBe(true);
  });

  it("scores content assertions higher than stateless ones", () => {
    const weak = evaluateTestQuality(
      baseIr([
        { kind: "assert", target: { element: "e" }, check: "visible", provenance: { source: "documented" } },
      ]),
      { knownElements: ["e"] },
    );
    const strong = evaluateTestQuality(
      baseIr([
        {
          kind: "assert",
          target: { element: "e" },
          check: "contains",
          expected: "Invalid credentials",
          provenance: { source: "documented" },
        },
      ]),
      { knownElements: ["e"] },
    );
    expect(strong.score).toBeGreaterThan(weak.score);
    expect(strong.issues.filter((issue) => issue.severity === "error")).toHaveLength(0);
  });

  it("flags very large timeouts as hardcoded-wait approximations", () => {
    const report = evaluateTestQuality(
      baseIr([
        { kind: "waitFor", element: "e", state: "visible", timeoutMs: 60_000 },
        { kind: "assert", target: { element: "e" }, check: "contains", expected: "x", provenance: { source: "documented" } },
      ]),
      { knownElements: ["e"] },
    );
    expect(report.issues.some((issue) => issue.message.includes("hardcoded"))).toBe(true);
  });

  it("detects duplicated step sequences among siblings", () => {
    const steps: TestIr["steps"] = [
      { kind: "navigate", target: "/#/login" },
      {
        kind: "assert",
        target: { element: "e" },
        check: "contains",
        expected: "x",
        provenance: { source: "documented" },
      },
    ];
    const first = baseIr(steps);
    const second = parseTestIr({ ...first, id: "TC-002" });
    const signatures = new Map<string, number>();
    for (const ir of [first, second]) {
      const signature = JSON.stringify(ir.steps.map((step) => ({ ...step, timeoutMs: undefined })));
      signatures.set(signature, (signatures.get(signature) ?? 0) + 1);
    }
    const report = evaluateTestQuality(first, { knownElements: ["e"], siblingStepSignatures: signatures });
    expect(report.issues.some((issue) => issue.message.includes("Duplicated"))).toBe(true);
  });

  it("a well-formed content-assertion test scores 1.0 minus pending-approval warning", () => {
    const report = evaluateTestQuality(
      baseIr([
        {
          kind: "assert",
          target: { element: "e" },
          check: "contains",
          expected: "x",
          provenance: { source: "observed" },
        },
      ]),
      { knownElements: ["e"] },
    );
    // Only the pending-approval warning (observed provenance).
    expect(report.score).toBe(0.9);
  });
});
