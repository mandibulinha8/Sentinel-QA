import { describe, expect, it } from "vitest";
import { AmbiguousElementError } from "@sentinelqa/core";
import type { LocatedCandidate, LocatorStrategy } from "./candidates.js";
import { filterCandidates, resolveLocator, type LocatorPolicy } from "./policy.js";

const DEFAULT_POLICY: LocatorPolicy = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
  ambiguityPolicy: "flag",
  forbidFragile: true,
};

function located(
  strategy: LocatorStrategy,
  value: Record<string, unknown> | string,
  meta: Partial<LocatedCandidate["meta"]> = {},
): LocatedCandidate {
  return {
    candidate: { strategy, value } as LocatedCandidate["candidate"],
    meta: { rank: 0, ...meta },
  };
}

describe("filterCandidates", () => {
  it("drops disabled strategies and keeps policy order irrelevant here", () => {
    const result = filterCandidates(
      [located("testid", "a"), located("css", "#x"), located("ai", { description: "d" })],
      DEFAULT_POLICY,
    );
    expect(result.accepted).toHaveLength(2);
    expect(result.rejected.map((r) => r.candidate.strategy)).toEqual(["ai"]);
  });

  it("drops fragile css when forbidFragile is on, keeps them when off", () => {
    const fragile = located("css", "li:nth-child(2)");
    expect(filterCandidates([fragile], DEFAULT_POLICY).accepted).toHaveLength(0);
    const relaxed = { ...DEFAULT_POLICY, forbidFragile: false };
    expect(filterCandidates([fragile], relaxed).accepted).toHaveLength(1);
  });

  it("deduplicates equivalent candidates", () => {
    const result = filterCandidates([located("id", "x"), located("id", "x", { rank: 5 })], DEFAULT_POLICY);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected[0]!.reasons[0]).toContain("duplicate");
  });
});

describe("resolveLocator", () => {
  it("resolves a single candidate", () => {
    const result = resolveLocator([located("testid", "submit")], DEFAULT_POLICY);
    expect(result.status).toBe("resolved");
    expect(result.candidate?.candidate).toEqual({ strategy: "testid", value: "submit" });
  });

  it("prefers higher-priority strategies over lower ones", () => {
    const result = resolveLocator(
      [located("css", "#fallback"), located("testid", "primary"), located("role", { role: "button", name: "Go" })],
      DEFAULT_POLICY,
    );
    expect(result.status).toBe("resolved");
    expect(result.candidate?.candidate.strategy).toBe("testid");
  });

  it("uses rank to break ties within the same strategy", () => {
    const result = resolveLocator(
      [located("testid", "old", { rank: 1 }), located("testid", "new", { rank: 5 })],
      DEFAULT_POLICY,
    );
    expect(result.status).toBe("resolved");
    expect(result.candidate?.candidate).toEqual({ strategy: "testid", value: "new" });
  });

  it("reports ambiguity instead of picking the first candidate", () => {
    const result = resolveLocator(
      [located("testid", "first"), located("testid", "second")],
      DEFAULT_POLICY,
    );
    expect(result.status).toBe("ambiguous");
    expect(result.tied).toHaveLength(2);
    expect(result.reason).toContain("tie");
  });

  it("throws on ambiguity when policy is fail", () => {
    const strict = { ...DEFAULT_POLICY, ambiguityPolicy: "fail" as const };
    expect(() =>
      resolveLocator([located("testid", "first"), located("testid", "second")], strict),
    ).toThrow(AmbiguousElementError);
  });

  it("is unresolvable when there are no candidates", () => {
    const result = resolveLocator([], DEFAULT_POLICY);
    expect(result.status).toBe("unresolvable");
    expect(result.reason).toContain("no locator candidates");
  });

  it("is unresolvable when everything is rejected by policy", () => {
    const result = resolveLocator([located("css", "li:nth-child(2)")], DEFAULT_POLICY);
    expect(result.status).toBe("unresolvable");
    expect(result.reason).toContain("nth-position");
  });

  it("ignores strategies missing from enabledStrategies", () => {
    const minimal = { ...DEFAULT_POLICY, enabledStrategies: ["role" as LocatorStrategy] };
    const result = resolveLocator([located("testid", "x"), located("role", { role: "button", name: "Go" })], minimal);
    expect(result.status).toBe("resolved");
    expect(result.candidate?.candidate.strategy).toBe("role");
  });
});