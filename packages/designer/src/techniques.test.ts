import { describe, expect, it } from "vitest";
import type { DecisionTable, Parameter, StateMachine } from "./contracts.js";
import {
  applyRiskBasedPrioritization,
  boundaryValueAnalysis,
  bugRegressionSeeds,
  decisionTableTesting,
  discoveredFlowSeeds,
  equivalencePartitioning,
  pairwiseCombinations,
  stateTransitionTesting,
} from "./techniques.js";

/**
 * Unit tests for the deterministic formal techniques (instructions §8). These
 * must be reproducible without any AI provider.
 */

function param(partial: Partial<Parameter> & Pick<Parameter, "id" | "name">): Parameter {
  return {
    kind: "text",
    requirementIds: [],
    partitions: [],
    enumValues: [],
    rules: [],
    risk: "medium",
    ...partial,
  };
}

describe("equivalencePartitioning", () => {
  it("generates one case per partition, negative for invalid ones", () => {
    const parameter = param({
      id: "status",
      name: "Status",
      requirementIds: ["REQ-1"],
      partitions: [
        { id: "active", label: "Active", exampleValues: ["active"], valid: true },
        { id: "inactive", label: "Inactive", exampleValues: ["inactive"], valid: true },
        { id: "bogus", label: "Bogus", exampleValues: ["banana"], valid: false },
      ],
    });
    const seeds = equivalencePartitioning([parameter]);
    expect(seeds).toHaveLength(3);
    expect(seeds.map((seed) => seed.testType)).toEqual(["functional", "functional", "negative"]);
    expect(seeds[2]!.technique).toBe("equivalence_partitioning");
    expect(seeds[0]!.requirementIds).toEqual(["REQ-1"]);
    expect(seeds[0]!.expectedResults[0]!.provenance.source).toBe("documented");
  });

  it("produces nothing for parameters without partitions", () => {
    expect(equivalencePartitioning([param({ id: "x", name: "X" })])).toEqual([]);
  });
});

describe("boundaryValueAnalysis", () => {
  it("covers min/max boundaries plus interior, negative out-of-range", () => {
    const parameter = param({
      id: "qty",
      name: "Quantity",
      kind: "number",
      requirementIds: ["REQ-2"],
      numericRange: { min: 1, max: 10 },
    });
    const seeds = boundaryValueAnalysis([parameter]);
    // min, interior, max (valid) + min-1, max+1 (negative) = 5
    expect(seeds).toHaveLength(5);
    const values = seeds.flatMap((seed) => seed.testData.map((row) => row["qty"]));
    expect(values).toEqual(expect.arrayContaining([0, 1, 5, 10, 11]));
    const negatives = seeds.filter((seed) => seed.testType === "negative");
    expect(negatives).toHaveLength(2);
    expect(seeds.every((seed) => seed.technique === "boundary_value_analysis")).toBe(true);
  });

  it("skips degenerate ranges and non-numeric parameters", () => {
    expect(boundaryValueAnalysis([param({ id: "a", name: "A", numericRange: { min: 5, max: 1 } })])).toEqual([]);
    expect(boundaryValueAnalysis([param({ id: "b", name: "B" })])).toEqual([]);
  });
});

describe("decisionTableTesting", () => {
  it("generates one case per rule row", () => {
    const table: DecisionTable = {
      id: "DT-1",
      name: "Discount",
      conditions: ["member", "total"],
      rules: [
        { values: ["yes", "high"], outcome: "20% off" },
        { values: ["no", "high"], outcome: "no discount" },
        { values: ["yes", "low"], outcome: "5% off" },
      ],
      requirementIds: ["REQ-3"],
    };
    const seeds = decisionTableTesting([table]);
    expect(seeds).toHaveLength(3);
    expect(seeds[0]!.title).toContain("20% off");
    expect(seeds[0]!.testData[0]).toEqual({ member: "yes", total: "high" });
    expect(seeds[0]!.technique).toBe("decision_table");
  });

  it("drops malformed rows (wrong value count) is handled upstream; here rows are trusted", () => {
    const table: DecisionTable = {
      id: "DT-2",
      name: "Single",
      conditions: ["a"],
      rules: [{ values: ["x"], outcome: "y" }],
      requirementIds: [],
    };
    expect(decisionTableTesting([table])).toHaveLength(1);
  });
});

describe("stateTransitionTesting", () => {
  const machine: StateMachine = {
    id: "SM-1",
    name: "Order",
    initial: "draft",
    states: ["draft", "placed", "shipped"],
    transitions: [
      { from: "draft", to: "placed", trigger: "place" },
      { from: "placed", to: "shipped", trigger: "ship" },
    ],
    requirementIds: ["REQ-4"],
  };

  it("covers each transition and flags an undefined trigger from the initial state", () => {
    const seeds = stateTransitionTesting([machine]);
    // 2 valid transitions + 1 invalid (ship is not defined from draft)
    expect(seeds).toHaveLength(3);
    const invalid = seeds.find((seed) => seed.testType === "negative");
    expect(invalid).toBeDefined();
    expect(invalid!.expectedResults[0]!.provenance.source).toBe("inferred");
    expect(seeds.filter((seed) => seed.testType === "functional")).toHaveLength(2);
  });

  it("flags a trigger undefined from the initial state even when defined elsewhere", () => {
    const toggle: StateMachine = {
      id: "SM-2",
      name: "Toggle",
      initial: "off",
      states: ["off", "on"],
      transitions: [
        { from: "off", to: "on", trigger: "turnOn" },
        { from: "on", to: "off", trigger: "turnOff" },
      ],
      requirementIds: [],
    };
    // "turnOff" is defined (from "on") but NOT from the initial "off" →
    // firing it from the initial state is unspecified → negative case.
    const seeds = stateTransitionTesting([toggle]);
    expect(seeds.filter((seed) => seed.testType === "negative")).toHaveLength(1);
  });
});

describe("pairwiseCombinations", () => {
  it("covers every pair for two parameters (full cross product)", () => {
    const a = param({ id: "browser", name: "Browser", enumValues: ["chrome", "firefox"] });
    const b = param({ id: "os", name: "OS", enumValues: ["win", "mac", "linux"] });
    const seeds = pairwiseCombinations([a, b]);
    // Full cross product = 2 * 3 = 6 cases.
    expect(seeds).toHaveLength(6);
    const combos = new Set(seeds.map((seed) => `${seed.testData[0]!.browser}|${seed.testData[0]!.os}`));
    expect(combos.size).toBe(6);
    expect(seeds.every((seed) => seed.technique === "pairwise")).toBe(true);
  });

  it("keeps the case count bounded for larger inputs", () => {
    const params = ["p1", "p2", "p3", "p4"].map((id) =>
      param({ id, name: id, enumValues: ["x", "y", "z"] }),
    );
    const seeds = pairwiseCombinations(params, 12);
    expect(seeds.length).toBeLessThanOrEqual(12);
    expect(seeds.length).toBeGreaterThan(0);
  });

  it("needs at least two discrete parameters", () => {
    expect(pairwiseCombinations([param({ id: "solo", name: "Solo", enumValues: ["a"] })])).toEqual([]);
    expect(pairwiseCombinations([])).toEqual([]);
  });
});

describe("bug + flow seeds", () => {
  it("maps each historical bug to a regression case", () => {
    const seeds = bugRegressionSeeds([
      { id: "BUG-1", title: "Crash on empty cart", description: "Checkout crashed when the cart was empty." },
    ]);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]!.testType).toBe("regression");
    expect(seeds[0]!.requirementIds).toEqual(["BUG-1"]);
    expect(seeds[0]!.expectedResults[0]!.provenance.source).toBe("documented");
  });

  it("maps each discovered flow to a model-based scenario with observed provenance", () => {
    const seeds = discoveredFlowSeeds([
      { id: "F-1", name: "Login", steps: ["Open login", "Enter credentials", "Submit"] },
    ]);
    expect(seeds).toHaveLength(1);
    expect(seeds[0]!.technique).toBe("model_based");
    expect(seeds[0]!.steps).toHaveLength(3);
    expect(seeds[0]!.expectedResults[0]!.provenance.source).toBe("observed");
    expect(seeds[0]!.oracleMode).toBe("characterization");
  });
});

describe("applyRiskBasedPrioritization", () => {
  it("sorts by risk descending", () => {
    const items = [
      { risk: "low" as const, title: "b" },
      { risk: "critical" as const, title: "a" },
      { risk: "high" as const, title: "c" },
    ];
    const sorted = applyRiskBasedPrioritization(items);
    expect(sorted.map((item) => item.risk)).toEqual(["critical", "high", "low"]);
  });
});
