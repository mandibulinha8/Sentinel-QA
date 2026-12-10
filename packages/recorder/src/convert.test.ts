import { describe, expect, it } from "vitest";
import type { RecordedElement } from "@sentinelqa/browser";
import { flowSchema, testIrSchema, type Step } from "@sentinelqa/ir";
import { convertRecording } from "./convert.js";
import type { IdentifiedTarget, Recording, RecordedAction } from "./types.js";

/**
 * Unit tests for recording → Test IR conversion (instructions §12, ADR-0003):
 * deterministic step mapping, observed-only oracles, element collection and
 * reusable-flow detection with parameterization.
 */

function element(partial: Partial<RecordedElement> & { tag: string }): RecordedElement {
  return {
    role: null,
    accessibleName: null,
    testId: null,
    id: null,
    name: null,
    type: null,
    placeholder: null,
    text: null,
    value: null,
    checked: null,
    disabled: false,
    href: null,
    formAction: null,
    attributes: {},
    ...partial,
  };
}

function target(partial: Partial<RecordedElement> & { tag: string }, logicalId: string): IdentifiedTarget {
  const el = element(partial);
  return {
    element: el,
    key: el.testId !== null ? `testid:${el.testId}` : `elem:${el.tag}`,
    logicalId,
    candidates:
      el.testId !== null
        ? [{ candidate: { strategy: "testid", value: el.testId }, meta: { rank: 0, source: "recorder" } }]
        : [],
  };
}

function recording(partial: Partial<Recording> & { actions: RecordedAction[] }): Recording {
  return {
    recordingId: "rec_abcdefgh1234",
    startUrl: "http://app.test/login",
    pages: ["http://app.test/login"],
    startedAt: "2026-12-10T10:00:00.000Z",
    finishedAt: "2026-12-10T10:05:00.000Z",
    ...partial,
  };
}

const convertOptions = { testId: "REC-001", testName: "Recorded login", suite: "recorded" } as const;

describe("convertRecording — basic mapping", () => {
  const rec = recording({
    pages: ["http://app.test/login", "http://app.test/#/dashboard"],
    actions: [
      { kind: "navigate", url: "http://app.test/login", at: "2026-12-10T10:00:00.000Z" },
      { kind: "fill", target: target({ tag: "input", testId: "login.email", type: "email" }, "login.email"), value: "admin@reference.local", at: "2026-12-10T10:00:05.000Z" },
      { kind: "click", target: target({ tag: "button", testId: "login.submit", role: "button", accessibleName: "Sign in" }, "login.submit"), at: "2026-12-10T10:00:06.000Z" },
      { kind: "navigate", url: "http://app.test/#/dashboard", at: "2026-12-10T10:00:07.000Z" },
    ],
  });

  it("maps actions 1:1 to IR steps referencing logical ids", () => {
    const result = convertRecording({ ...convertOptions, recording: rec });
    // The trailing navigate follows the click that caused it → folded noise.
    const kinds = result.test.steps.map((step) => step.kind);
    expect(kinds).toEqual(["navigate", "fill", "click", "assert"]);
    const fill = result.test.steps[1] as Extract<Step, { kind: "fill" }>;
    expect(fill.element).toBe("login.email");
    expect(fill.value).toBe("admin@reference.local");
    const click = result.test.steps[2] as Extract<Step, { kind: "click" }>;
    expect(click.element).toBe("login.submit");
  });

  it("emits an observed-only URL assertion for the final page reached", () => {
    const result = convertRecording({ ...convertOptions, recording: rec });
    const assertion = result.test.steps[3] as Extract<Step, { kind: "assert" }>;
    expect(assertion.target).toEqual({ url: true });
    expect(assertion.check).toBe("contains");
    expect(assertion.expected).toBe("#/dashboard");
    expect(assertion.provenance?.source).toBe("observed");
    expect(assertion.provenance?.note).toContain(rec.recordingId);
  });

  it("produces a characterization test tagged 'recorded' with recorder metadata", () => {
    const result = convertRecording({ ...convertOptions, recording: rec, correlationId: "corr_1" });
    expect(result.test.oracleMode).toBe("characterization");
    expect(result.test.tags).toContain("recorded");
    expect(result.test.metadata.generatedBy).toBe("recorder");
    expect(result.test.metadata.recordingId).toBe("rec_abcdefgh1234");
    expect(result.test.metadata.correlationId).toBe("corr_1");
  });

  it("collects registry elements with strict candidates and descriptions", () => {
    const result = convertRecording({ ...convertOptions, recording: rec });
    expect(result.elements.map((e) => e.logicalId)).toEqual(["login.email", "login.submit"]);
    expect(result.elements[0]!.candidates).toHaveLength(1);
    // Description falls back: accessibleName → name → logicalId.
    expect(result.elements[0]!.description).toBe("login.email");
    expect(result.elements[1]!.description).toBe("Sign in");
  });

  it("produces a test that passes the IR schema", () => {
    const result = convertRecording({ ...convertOptions, recording: rec });
    expect(() => testIrSchema.parse(result.test)).not.toThrow();
  });
});

describe("convertRecording — edge cases", () => {
  it("deduplicates colliding logical ids with numeric suffixes", () => {
    const rec = recording({
      actions: [
        { kind: "navigate", url: "http://app.test/a", at: "t" },
        { kind: "click", target: target({ tag: "button", testId: "save" }, "save"), at: "t" },
        { kind: "click", target: { ...target({ tag: "button", name: "save" }, "save"), key: "name:save" }, at: "t" },
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: rec });
    const clickElements = result.test.steps.filter((s) => s.kind === "click").map((s) => (s as Extract<Step, { kind: "click" }>).element);
    expect(clickElements).toEqual(["save", "save_2"]);
    expect(result.elements.map((e) => e.logicalId)).toEqual(["save", "save_2"]);
  });

  it("warns when no navigation was observed (no oracle yet)", () => {
    const rec = recording({
      actions: [{ kind: "navigate", url: "http://app.test/login", at: "t" }],
    });
    const result = convertRecording({ ...convertOptions, recording: rec });
    expect(result.diagnostics.some((d) => d.includes("no oracle"))).toBe(true);
    // Still schema-valid: a fallback navigate keeps steps >= 1.
    expect(() => testIrSchema.parse(result.test)).not.toThrow();
  });

  it("warns about elements without strict locator candidates", () => {
    const bare: IdentifiedTarget = {
      element: element({ tag: "div" }),
      key: "elem:div",
      logicalId: "div_1",
      candidates: [],
    };
    const rec = recording({
      actions: [
        { kind: "navigate", url: "http://app.test/login", at: "t" },
        { kind: "click", target: bare, at: "t" },
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: rec });
    expect(result.diagnostics.some((d) => d.includes("no strict locator candidate"))).toBe(true);
  });
});

describe("convertRecording — navigation noise folding", () => {
  it("drops the navigate caused by the preceding click (SPA transition)", () => {
    const rec = recording({
      pages: ["http://app.test/login", "http://app.test/#/dashboard"],
      actions: [
        { kind: "navigate", url: "http://app.test/login", at: "t" },
        { kind: "fill", target: target({ tag: "input", testId: "login.email" }, "login.email"), value: "a@b.c", at: "t" },
        { kind: "click", target: target({ tag: "button", testId: "login.submit" }, "login.submit"), at: "t" },
        { kind: "navigate", url: "http://app.test/#/dashboard", at: "t" }, // caused by the click
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: rec });
    const kinds = result.test.steps.map((step) => step.kind);
    expect(kinds).toEqual(["navigate", "fill", "click", "assert"]);
  });

  it("collapses consecutive navigates to the settled URL", () => {
    const rec = recording({
      pages: ["http://app.test/", "http://app.test/#/login"],
      actions: [
        { kind: "navigate", url: "http://app.test/", at: "t" },
        { kind: "navigate", url: "http://app.test/#/login", at: "t" }, // app boot redirect
        { kind: "click", target: target({ tag: "button", testId: "go" }, "go"), at: "t" },
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: rec });
    const first = result.test.steps[0] as Extract<Step, { kind: "navigate" }>;
    expect(first.target).toBe("/#/login");
  });

  it("keeps a navigate that follows a fill (nothing else expresses it)", () => {
    const rec = recording({
      pages: ["http://app.test/search", "http://app.test/results"],
      actions: [
        { kind: "navigate", url: "http://app.test/search", at: "t" },
        { kind: "fill", target: target({ tag: "input", testId: "q" }, "q"), value: "term", at: "t" },
        { kind: "navigate", url: "http://app.test/results", at: "t" },
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: rec });
    const kinds = result.test.steps.map((step) => step.kind);
    expect(kinds).toEqual(["navigate", "fill", "navigate", "assert"]);
  });
});

describe("convertRecording — reusable flow detection", () => {
  // Two identical fill+click subsequences with different typed values.
  const repeated = recording({
    actions: [
      { kind: "navigate", url: "http://app.test/items", at: "t" },
      { kind: "fill", target: target({ tag: "input", testId: "items.name" }, "items.name"), value: "Chair", at: "t" },
      { kind: "click", target: target({ tag: "button", testId: "items.add" }, "items.add"), at: "t" },
      { kind: "fill", target: target({ tag: "input", testId: "items.name" }, "items.name"), value: "Lamp", at: "t" },
      { kind: "click", target: target({ tag: "button", testId: "items.add" }, "items.add"), at: "t" },
    ],
  });

  it("extracts the repeated subsequence as a parameterized flow", () => {
    const result = convertRecording({ ...convertOptions, recording: repeated });
    expect(result.flows).toHaveLength(1);
    const flow = result.flows[0]!;
    expect(flow.params).toEqual(["name"]);
    expect(flow.steps).toHaveLength(2);
    const fill = flow.steps[0] as Extract<Step, { kind: "fill" }>;
    expect(fill.value).toBe("{{name}}");
    expect(() => flowSchema.parse(flow)).not.toThrow();
  });

  it("replaces every occurrence with a runFlow step carrying that occurrence's values", () => {
    const result = convertRecording({ ...convertOptions, recording: repeated });
    const runFlows = result.test.steps.filter((s) => s.kind === "runFlow") as Extract<Step, { kind: "runFlow" }>[];
    expect(runFlows).toHaveLength(2);
    expect(runFlows[0]!.with).toEqual({ name: "Chair" });
    expect(runFlows[1]!.with).toEqual({ name: "Lamp" });
    expect(result.test.steps[0]!.kind).toBe("navigate");
    expect(() => testIrSchema.parse(result.test)).not.toThrow();
  });

  it("does not extract a flow when actions do not repeat", () => {
    const once = recording({
      actions: [
        { kind: "navigate", url: "http://app.test/items", at: "t" },
        { kind: "fill", target: target({ tag: "input", testId: "items.name" }, "items.name"), value: "Chair", at: "t" },
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: once });
    expect(result.flows).toHaveLength(0);
  });

  it("ignores submit events when detecting structure (login submit must not glue blocks)", () => {
    // Mirrors the reference-app acceptance scenario: a login block ending in
    // submit, then two identical "add" blocks (each ending in submit). The
    // flow must be the add block only — twice, parameterized.
    const withSubmits = recording({
      pages: ["http://app.test/login", "http://app.test/dashboard"],
      actions: [
        { kind: "navigate", url: "http://app.test/login", at: "t" },
        { kind: "fill", target: target({ tag: "input", testId: "login.email" }, "login.email"), value: "a@b.c", at: "t" },
        { kind: "click", target: target({ tag: "button", testId: "login.submit" }, "login.submit"), at: "t" },
        { kind: "submit", form: { action: null, method: null, name: null, fields: [] }, at: "t" },
        { kind: "navigate", url: "http://app.test/dashboard", at: "t" }, // caused by the click
        { kind: "click", target: target({ tag: "button", testId: "items.add" }, "items.add"), at: "t" },
        { kind: "fill", target: target({ tag: "input", testId: "items.name" }, "items.name"), value: "Chair", at: "t" },
        { kind: "click", target: target({ tag: "button", testId: "items.submit" }, "items.submit"), at: "t" },
        { kind: "submit", form: { action: null, method: null, name: null, fields: [] }, at: "t" },
        { kind: "click", target: target({ tag: "button", testId: "items.add" }, "items.add"), at: "t" },
        { kind: "fill", target: target({ tag: "input", testId: "items.name" }, "items.name"), value: "Lamp", at: "t" },
        { kind: "click", target: target({ tag: "button", testId: "items.submit" }, "items.submit"), at: "t" },
        { kind: "submit", form: { action: null, method: null, name: null, fields: [] }, at: "t" },
      ],
    });
    const result = convertRecording({ ...convertOptions, recording: withSubmits });
    expect(result.flows).toHaveLength(1);
    expect(result.flows[0]!.params).toEqual(["name"]);
    const runFlows = result.test.steps.filter((s) => s.kind === "runFlow") as Extract<Step, { kind: "runFlow" }>[];
    expect(runFlows).toHaveLength(2);
    expect(runFlows[0]!.with).toEqual({ name: "Chair" });
    expect(runFlows[1]!.with).toEqual({ name: "Lamp" });
    // The login submit did NOT glue into the flow: steps are navigate, fill,
    // click, runFlow, runFlow (+ observed assert).
    expect(result.test.steps.map((s) => s.kind)).toEqual(["navigate", "fill", "click", "runFlow", "runFlow", "assert"]);
  });
});
