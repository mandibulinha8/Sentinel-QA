import { describe, expect, it } from "vitest";
import type { AiChatResult } from "@sentinelqa/ai";
import { analyzeDesign } from "./analysis.js";
import { extractDesignModel, mergeModels } from "./extraction.js";
import { designTestCases } from "./generate.js";
import { testCaseSchema, type DesignInput, type Requirement } from "./contracts.js";

/**
 * Pipeline tests (instructions §8): deterministic case generation without AI,
 * AI extraction with a stubbed chat surface (CI-reproducible), defensive
 * filtering of invented references, and redundancy/coverage analysis.
 */

const REQUIREMENTS: Requirement[] = [
  { id: "LOGIN-REQ-1", title: "Login", description: "Users sign in with email and password.", source: "story" },
  { id: "LOGIN-REQ-2", title: "Validation", description: "Invalid credentials are rejected.", source: "acceptance_criteria" },
];

const INPUT: DesignInput = {
  requirements: REQUIREMENTS,
  documents: [],
  bugs: [],
  existingTests: [],
  discoveredFlows: [],
  parameters: [
    {
      id: "login.email",
      name: "Email",
      kind: "email",
      requirementIds: ["LOGIN-REQ-1"],
      partitions: [
        { id: "valid", label: "Valid email", exampleValues: ["qa@example.com"], valid: true },
        { id: "invalid", label: "Not an email", exampleValues: ["banana"], valid: false },
      ],
      rules: [],
      risk: "high",
    },
  ],
};

/** Stub chat surface: returns a canned structured payload. */
function stubChat(payload: unknown): { chat: <T>(request: never) => Promise<AiChatResult<T>> } {
  return {
    chat: async () => ({
      content: JSON.stringify(payload),
      data: payload,
      toolCalls: [],
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 20 },
      strategy: "prompt_extraction",
      attempts: 1,
    }),
  };
}

describe("designTestCases — deterministic core (no AI)", () => {
  it("generates cases from the manual parameter model with traceability", async () => {
    const result = await designTestCases(INPUT);
    expect(result.modelSource).toBe("manual");
    expect(result.cases.length).toBeGreaterThanOrEqual(2); // valid + invalid partition
    for (const testCase of result.cases) {
      expect(() => testCaseSchema.parse(testCase)).not.toThrow();
      expect(testCase.approvalStatus).toBe("pending"); // never auto-approved
    }
    const valid = result.cases.find((testCase) => testCase.testType === "functional");
    expect(valid?.requirementIds).toEqual(["LOGIN-REQ-1"]);
    expect(valid?.expectedResults[0]!.provenance.source).toBe("documented");
    const negative = result.cases.find((testCase) => testCase.testType === "negative");
    expect(negative).toBeDefined();
  });

  it("assigns ids TC-001… in risk-prioritized order", async () => {
    const result = await designTestCases(INPUT);
    expect(result.cases[0]!.id).toBe("TC-001");
    expect(result.cases.map((testCase) => testCase.id)).toEqual(result.cases.map((_, index) => `TC-${String(index + 1).padStart(3, "0")}`));
  });

  it("maps historical bugs to regression cases and flows to scenarios", async () => {
    const input: DesignInput = {
      ...INPUT,
      parameters: [],
      bugs: [{ id: "BUG-7", title: "Session leak", description: "Sessions survived logout." }],
      discoveredFlows: [{ id: "F-1", name: "Login flow", steps: ["Open login", "Submit", "Expect dashboard"] }],
    };
    const result = await designTestCases(input);
    const regression = result.cases.find((testCase) => testCase.testType === "regression");
    const scenario = result.cases.find((testCase) => testCase.technique === "model_based");
    expect(regression).toBeDefined();
    expect(regression!.requirementIds).toEqual(["BUG-7"]);
    expect(scenario).toBeDefined();
    expect(scenario!.expectedResults[0]!.provenance.source).toBe("observed");
    expect(scenario!.oracleMode).toBe("characterization");
  });

  it("applies BVA when a numeric range is provided", async () => {
    const input: DesignInput = {
      ...INPUT,
      parameters: [
        {
          id: "items.count",
          name: "Item count",
          kind: "number",
          requirementIds: [],
          partitions: [],
          numericRange: { min: 1, max: 5 },
          enumValues: [],
          rules: [],
          risk: "medium",
        },
      ],
    };
    const result = await designTestCases(input, { techniques: ["boundary_value_analysis"] });
    expect(result.cases.every((testCase) => testCase.technique === "boundary_value_analysis")).toBe(true);
    // min, interior, max (valid) + min-1, max+1 (negative) = 5 cases.
    expect(result.cases.length).toBe(5);
  });

  it("reports diagnostics when nothing can be generated", async () => {
    const result = await designTestCases({ requirements: [], documents: [], bugs: [], existingTests: [], discoveredFlows: [], parameters: [] });
    expect(result.cases).toHaveLength(0);
    expect(result.diagnostics.length).toBeGreaterThan(0);
  });
});

describe("extractDesignModel (stubbed AI)", () => {
  const extracted = {
    parameters: [
      {
        id: "login.password",
        name: "Password",
        kind: "text",
        requirementIds: ["LOGIN-REQ-1", "INVENTED-REQ"], // second must be filtered
        partitions: [{ id: "short", label: "Too short", exampleValues: ["x"], valid: false }],
        rules: [],
        risk: "high",
      },
    ],
    rules: [],
    risks: [{ description: "Weak passwords", requirementIds: ["LOGIN-REQ-2"], severity: "high" }],
    decisionTables: [],
  };

  it("extracts and filters invented requirement references", async () => {
    const model = await extractDesignModel(INPUT, { chat: stubChat(extracted) as never });
    expect(model).not.toBeNull();
    const password = model!.parameters.find((parameter) => parameter.id === "login.password");
    expect(password).toBeDefined();
    expect(password!.requirementIds).toEqual(["LOGIN-REQ-1"]); // INVENTED-REQ filtered
  });

  it("degrades to null when the AI fails", async () => {
    const failing = {
      chat: async () => {
        throw new Error("provider down");
      },
    };
    const model = await extractDesignModel(INPUT, { chat: failing as never });
    expect(model).toBeNull();
  });

  it("degrades to null on schema-invalid payloads", async () => {
    const model = await extractDesignModel(INPUT, { chat: stubChat({ nonsense: true }) as never });
    expect(model).toBeNull();
  });

  it("pipeline uses the AI model when available (modelSource=ai)", async () => {
    const result = await designTestCases(INPUT, { ai: { chat: stubChat(extracted) as never } });
    expect(result.modelSource).toBe("ai");
    // Both the manual email parameter and the extracted password parameter generate cases.
    const ids = result.cases.map((testCase) => testCase.title);
    expect(ids.some((title) => title.includes("Password"))).toBe(true);
    expect(ids.some((title) => title.includes("Email"))).toBe(true);
  });

  it("pipeline degrades gracefully when AI extraction fails", async () => {
    const failing = {
      chat: async () => {
        throw new Error("provider down");
      },
    };
    const result = await designTestCases(INPUT, { ai: { chat: failing as never } });
    expect(result.modelSource).toBe("degraded");
    expect(result.diagnostics.some((diagnostic) => diagnostic.includes("AI model extraction"))).toBe(true);
    // Deterministic cases still generated from the manual model.
    expect(result.cases.length).toBeGreaterThanOrEqual(2);
  });
});

describe("mergeModels", () => {
  it("manual parameters win over extracted ones with the same id", () => {
    const manual = {
      parameters: [{ id: "p", name: "Manual", kind: "text" as const, requirementIds: [], partitions: [], enumValues: [], rules: [], risk: "low" as const }],
      rules: [],
      risks: [],
      decisionTables: [],
      stateMachines: [],
    };
    const extracted = {
      parameters: [{ id: "p", name: "Extracted", kind: "text" as const, requirementIds: [], partitions: [], enumValues: [], rules: [], risk: "high" as const }],
      rules: [],
      risks: [],
      decisionTables: [],
      stateMachines: [],
    };
    const merged = mergeModels(manual, extracted);
    expect(merged.parameters).toHaveLength(1);
    expect(merged.parameters[0]!.name).toBe("Manual");
  });
});

describe("analyzeDesign", () => {
  it("detects duplicates and uncovered/single-covered requirements", async () => {
    // Two identical cases (same technique/requirements/data/expected) + one unique.
    const base = {
      id: "x",
      title: "t",
      description: "d",
      objective: "o",
      priority: "medium" as const,
      risk: "medium" as const,
      testType: "functional" as const,
      technique: "equivalence_partitioning" as const,
      requirementIds: ["R-1"],
      preconditions: [],
      testData: [{ field: "value" }],
      steps: [{ order: 1, action: "a" }],
      expectedResults: [{ description: "ok", provenance: { source: "documented" as const } }],
      evidence: [],
      confidence: 0.8,
      dependencies: [],
      approvalStatus: "pending" as const,
      oracleMode: "requirement" as const,
    };
    const cases = [
      { ...base, id: "TC-001" },
      { ...base, id: "TC-002" }, // duplicate of TC-001
      { ...base, id: "TC-003", requirementIds: ["R-2"], testData: [{ field: "other" }], title: "different" },
    ];
    const requirements: Requirement[] = [
      { id: "R-1", title: "a", description: "b", source: "functional" },
      { id: "R-2", title: "c", description: "d", source: "functional" },
      { id: "R-3", title: "e", description: "f", source: "functional" },
    ];
    const analysis = analyzeDesign(cases, requirements);
    expect(analysis.duplicates).toEqual([["TC-001", "TC-002"]]);
    expect(analysis.uncoveredRequirements).toEqual(["R-3"]);
    // R-1 is covered by two (duplicate) cases → not "single"; R-2 by one.
    expect(analysis.singleCoverage).toEqual(["R-2"]);
  });
});
