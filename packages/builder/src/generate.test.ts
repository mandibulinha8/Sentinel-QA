import { describe, expect, it } from "vitest";
import { assembleTest, buildFromCase } from "./index.js";
import type { BuildContext } from "./contracts.js";
import { interpretDeterministically, type CaseLike, type InterpretResult } from "./index.js";

/**
 * IR assembly tests (instructions §13.5–13.6): deterministic combination of
 * case + interpretation into a validated TestIr. Provenance always comes from
 * the case's expected results.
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

function epCase(overrides: Partial<CaseLike> = {}): CaseLike {
  return {
    id: "TC-001",
    title: "Email: Not an email",
    description: "d",
    objective: "o",
    requirementIds: ["REQ-LOGIN"],
    preconditions: [],
    testData: [{ "login.email": "banana" }],
    steps: [{ order: 1, action: 'Enter banana in "Email" and submit the form.' }],
    expectedResults: [
      {
        description: "Rejected with a validation error.",
        provenance: { source: "documented", ref: "REQ-LOGIN", note: "EP partition" },
      },
    ],
    oracleMode: "requirement",
    priority: "high",
    risk: "high",
    confidence: 0.8,
    ...overrides,
  };
}

describe("assembleTest", () => {
  it("produces a valid TestIr with provenance inherited from the case", () => {
    const testCase = epCase();
    const interpretation = interpretDeterministically(testCase, CONTEXT)!;
    const built = assembleTest(testCase, interpretation, CONTEXT, { startUrl: "/#/login" });

    expect(built.ir.id).toBe("TC-001");
    expect(built.ir.testCaseId).toBe("TC-001");
    expect(built.ir.suite).toBe("built");
    expect(built.ir.requirements).toEqual(["REQ-LOGIN"]);
    expect(built.ir.priority).toBe("high");
    expect(built.ir.metadata.generatedBy).toBe("ai");
    expect(built.ir.metadata.confidence).toBe(0.8);

    // Steps: navigate + fill + click + assert.
    expect(built.ir.steps.map((step) => step.kind)).toEqual(["navigate", "fill", "click", "assert"]);
    const assertStep = built.ir.steps[3]!;
    expect(assertStep.kind).toBe("assert");
    if (assertStep.kind === "assert") {
      // Provenance comes from the case expected result — never from AI.
      expect(assertStep.provenance).toEqual({ source: "documented", ref: "REQ-LOGIN", note: "EP partition" });
      expect(assertStep.description).toBe("Rejected with a validation error.");
      expect(assertStep.check).toBe("visible");
    }
  });

  it("does not prepend navigate when the interpretation already starts with one", () => {
    const testCase = epCase();
    const interpretation: InterpretResult = {
      steps: [{ kind: "navigate", target: "/#/login" }],
      assertions: [{ expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" }],
      justification: null,
      diagnostics: [],
      source: "ai",
    };
    const built = assembleTest(testCase, interpretation, CONTEXT, { startUrl: "http://elsewhere/" });
    expect(built.ir.steps[0]).toEqual({ kind: "navigate", target: "/#/login" });
  });

  it("keeps single-row test data inlined (no matrix)", () => {
    const testCase = epCase();
    const interpretation = interpretDeterministically(testCase, CONTEXT)!;
    const built = assembleTest(testCase, interpretation, CONTEXT);
    expect(built.ir.matrix).toBeUndefined();
    expect(built.ir.data).toEqual({ "login.email": "banana" });
  });

  it("derives identifier-safe matrix rows for multi-row data", () => {
    const testCase = epCase({
      testData: [
        { "login.email": "a@x.com" },
        { "login.email": "b@x.com" },
      ],
    });
    const built = assembleTest(testCase, {
      steps: [{ kind: "fill", element: "login.email", value: "{{login_email}}" }],
      assertions: [{ expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" }],
      justification: null,
      diagnostics: [],
      source: "ai",
    }, CONTEXT);
    expect(built.ir.matrix).toEqual([{ login_email: "a@x.com" }, { login_email: "b@x.com" }]);
  });

  it("sanitizes case ids into valid IR document ids", () => {
    const testCase = epCase({ id: "TC/00 1" });
    const interpretation = interpretDeterministically(epCase(), CONTEXT)!;
    const built = assembleTest(testCase, interpretation, CONTEXT);
    expect(built.ir.id).toBe("TC-00-1"); // sanitized (invalid chars → dashes)
    expect(built.ir.testCaseId).toBe("TC/00 1"); // original preserved
  });
});

describe("buildFromCase", () => {
  it("builds an interpretable case end to end", async () => {
    const result = await buildFromCase(epCase(), CONTEXT, { assemble: { startUrl: "/#/login" } });
    expect("ir" in result).toBe(true);
    if ("ir" in result) {
      expect(result.ir.steps.length).toBeGreaterThanOrEqual(3);
      expect(result.interpretationSource).toBe("deterministic");
    }
  });

  it("reports unbuilt cases when nothing can interpret them", async () => {
    const result = await buildFromCase(
      epCase({ steps: [{ order: 1, action: "Fly to the moon and back." }] }),
      CONTEXT,
    );
    expect("reason" in result).toBe(true);
    if ("reason" in result) expect(result.reason).toContain("could not be interpreted");
  });
});
