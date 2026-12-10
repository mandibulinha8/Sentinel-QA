import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import {
  assertValidReferences,
  collectElementReferences,
  collectProvenances,
  collectTemplateRefs,
  hasPendingApproval,
  parseFlow,
  parseTestIr,
  validateReferences,
} from "./validate.js";
import { flowSchema, type Flow } from "./schema.js";

const baseTest = {
  schemaVersion: "1",
  id: "TC-1",
  name: "Test",
  suite: "suite-a",
  steps: [{ kind: "navigate", target: "login" }],
};

describe("parseTestIr", () => {
  it("parses valid documents", () => {
    const test = parseTestIr(baseTest);
    expect(test.id).toBe("TC-1");
  });

  it("throws ValidationError with readable issues", () => {
    let caught: unknown;
    try {
      parseTestIr({ ...baseTest, suite: "BAD SUITE" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect((caught as ValidationError).message).toContain("suite");
  });
});

describe("collectElementReferences", () => {
  it("walks element targets, asserts and nested ifs", () => {
    const refs = collectElementReferences([
      { kind: "navigate", target: "login" },
      { kind: "fill", element: "login.email", value: "x" },
      { kind: "click", element: "login.submit" },
      {
        kind: "if",
        when: "{{flag}}",
        then: [{ kind: "waitFor", element: "dashboard.ready" }],
        else: [
          {
            kind: "assert",
            target: { value: { element: "profile.name" } },
            check: "equals",
            expected: "Ada",
            provenance: { source: "approved" },
          },
        ],
      },
      { kind: "assert", target: { url: true }, check: "contains", expected: "/x", provenance: { source: "approved" } },
    ]);
    expect(refs).toEqual(["login.email", "login.submit", "dashboard.ready", "profile.name"]);
  });
});

describe("collectTemplateRefs", () => {
  it("collects refs from string fields but not from element ids", () => {
    const refs = collectTemplateRefs([
      { kind: "fill", element: "{{notATemplate}}", value: "{{user.email}}" },
      { kind: "api", method: "POST", url: "/api/{{tenant}}", body: { token: "{{tokens.x}}" } },
      { kind: "if", when: "{{flag}}", then: [{ kind: "pressKey", key: "Enter" }] },
    ]);
    expect(refs).toContain("user.email");
    expect(refs).toContain("tenant");
    expect(refs).toContain("tokens.x");
    expect(refs).toContain("flag");
    expect(refs).not.toContain("notATemplate");
  });
});

describe("validateReferences", () => {
  const flow: Flow = flowSchema.parse({
    id: "FLOW-1",
    name: "f",
    params: ["username", "password"],
    steps: [{ kind: "click", element: "x" }],
  });
  const flows = new Map([[flow.id, flow]]);

  it("reports unknown elements and flows", () => {
    const test = parseTestIr({
      ...baseTest,
      steps: [
        { kind: "click", element: "does.not.exist" },
        { kind: "runFlow", flow: "GHOST", with: { username: "a", password: "b" } },
      ],
    });
    const result = validateReferences(test, { knownElements: ["real.element"], flows });
    expect(result.unknownElements).toEqual(["does.not.exist"]);
    expect(result.unknownFlows).toEqual(["GHOST"]);
  });

  it("reports flow parameter mismatches", () => {
    const test = parseTestIr({
      ...baseTest,
      steps: [{ kind: "runFlow", flow: "FLOW-1", with: { username: "a", extra: 1 } }],
    });
    const result = validateReferences(test, { flows });
    expect(result.flowParamIssues).toEqual([{ flowId: "FLOW-1", missing: ["password"], unknown: ["extra"] }]);
  });

  it("passes when everything resolves", () => {
    const test = parseTestIr({
      ...baseTest,
      steps: [
        { kind: "click", element: "real.element" },
        { kind: "runFlow", flow: "FLOW-1", with: { username: "a", password: "b" } },
      ],
    });
    const result = validateReferences(test, { knownElements: ["real.element"], flows });
    expect(result.unknownElements).toEqual([]);
    expect(result.unknownFlows).toEqual([]);
    expect(result.flowParamIssues).toEqual([]);
  });

  it("assertValidReferences aggregates problems", () => {
    const test = parseTestIr({
      ...baseTest,
      steps: [{ kind: "click", element: "ghost.element" }],
    });
    expect(() => assertValidReferences(test, { knownElements: [] })).toThrow(/unknown elements: ghost\.element/);
    expect(() => assertValidReferences(test, { knownElements: ["ghost.element"] })).not.toThrow();
  });
});

describe("provenance helpers", () => {
  const steps = [
    {
      kind: "assert" as const,
      target: { element: "a" },
      check: "visible" as const,
      provenance: { source: "documented" as const, ref: "REQ-1" },
    },
    {
      kind: "if" as const,
      when: "{{x}}",
      then: [
        {
          kind: "assert" as const,
          target: { element: "b" },
          check: "visible" as const,
          provenance: { source: "observed" as const },
        },
      ],
    },
  ];

  it("collects provenances recursively", () => {
    expect(collectProvenances(steps)).toHaveLength(2);
  });

  it("detects pending approval", () => {
    expect(hasPendingApproval(steps)).toBe(true);
    expect(hasPendingApproval(steps.filter((s) => s.kind !== "if"))).toBe(false);
  });
});

describe("parseFlow", () => {
  it("throws on invalid flows", () => {
    expect(() => parseFlow({ id: "F", name: "n", steps: [{ kind: "nope" }] })).toThrow(ValidationError);
  });
});