import { describe, expect, it } from "vitest";
import { parseTestIr, type Step, type TestIr } from "@sentinelqa/ir";
import type { LocatedCandidate } from "@sentinelqa/elements";
import {
  assertProposalSafe,
  assertTransition,
  canTransition,
  diagnoseFailure,
  isMaintenanceCategory,
  proposeRepair,
  type DiagnosisEvidence,
  type MaintenanceDiagnosis,
  type RepairContext,
} from "./index.js";

/**
 * Intelligent Maintenance unit tests (instructions §15): diagnosis across the
 * full category list, controlled repair proposals, the self-healing safety
 * invariant and the proposal lifecycle.
 */

function evidence(overrides: Partial<DiagnosisEvidence> = {}): DiagnosisEvidence {
  return {
    testId: "TC-001",
    error: "",
    assertionFailure: false,
    locatorFailure: false,
    ...overrides,
  };
}

function ir(steps: Step[]): TestIr {
  return parseTestIr({
    schemaVersion: "1",
    id: "TC-001",
    name: "Maintenance test",
    suite: "maint",
    requirements: [],
    priority: "medium",
    tags: [],
    oracleMode: "requirement",
    variables: {},
    data: {},
    setup: [],
    steps,
    teardown: [],
    metadata: { generatedBy: "manual" },
  });
}

const testid = (value: string, rank = 0): LocatedCandidate => ({
  candidate: { strategy: "testid", value },
  meta: { rank, source: "recorder" },
});

const POLICY = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"] as const,
  ambiguityPolicy: "flag" as const,
  forbidFragile: true,
};

// ---------------------------------------------------------------------------
// Diagnosis
// ---------------------------------------------------------------------------

describe("diagnoseFailure", () => {
  it("classifies authentication failures", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "Request failed with status 401 unauthorized" }));
    expect(diagnosis.category).toBe("authentication");
    expect(diagnosis.confidence).toBeGreaterThanOrEqual(0.8);
    expect(diagnosis.repairable).toBe(false);
    // The original error is always retained.
    expect(diagnosis.evidence.error).toContain("401");
  });

  it("classifies requirement changes from the explicit signal", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "something", requirementChanged: true }));
    expect(diagnosis.category).toBe("requirement_changed");
    expect(diagnosis.repairable).toBe(false);
  });

  it("classifies functional regressions (assertion failure)", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "expect(locator).toContainText: assertion failed", assertionFailure: true }));
    expect(diagnosis.category).toBe("functional_regression");
    expect(diagnosis.confidence).toBeGreaterThan(0.7);
    expect(diagnosis.repairable).toBe(false);
  });

  it("classifies locator changes", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "waiting for locator failed: resolved to 0 elements", locatorFailure: true }));
    expect(diagnosis.category).toBe("locator_changed");
    expect(diagnosis.repairable).toBe(true);
  });

  it("classifies timing issues", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "Test timed out after 30000ms" }));
    expect(diagnosis.category).toBe("timing");
    expect(diagnosis.repairable).toBe(true);
  });

  it("classifies environment issues", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "net::ERR_CONNECTION_REFUSED at navigation" }));
    expect(diagnosis.category).toBe("environment");
    expect(diagnosis.repairable).toBe(false);
  });

  it("classifies test data issues", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "unresolved template references in test data" }));
    expect(diagnosis.category).toBe("test_data");
  });

  it("flags flaky when history is mixed without a strong signal", () => {
    const diagnosis = diagnoseFailure(
      evidence({
        error: "Test timed out",
        previousRuns: [
          { status: "passed", at: "2026-01-01T00:00:00.000Z" },
          { status: "failed", at: "2026-01-02T00:00:00.000Z" },
        ],
      }),
    );
    expect(diagnosis.category).toBe("flaky");
  });

  it("does NOT flag flaky when a functional regression is present", () => {
    const diagnosis = diagnoseFailure(
      evidence({
        error: "expect(locator).toBeVisible assertion failed",
        assertionFailure: true,
        previousRuns: [
          { status: "passed", at: "2026-01-01T00:00:00.000Z" },
          { status: "failed", at: "2026-01-02T00:00:00.000Z" },
        ],
      }),
    );
    expect(diagnosis.category).toBe("functional_regression");
  });

  it("falls back to unknown with low confidence", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "something completely unexpected happened" }));
    expect(diagnosis.category).toBe("unknown");
    expect(diagnosis.confidence).toBeLessThan(0.5);
  });

  it("isMaintenanceCategory validates the vocabulary", () => {
    expect(isMaintenanceCategory("locator_changed")).toBe(true);
    expect(isMaintenanceCategory("nonsense")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Repair proposals
// ---------------------------------------------------------------------------

describe("proposeRepair — locator_changed", () => {
  const diagnosis: MaintenanceDiagnosis = diagnoseFailure(
    evidence({ error: "waiting for locator: resolved to 0 elements", locatorFailure: true }),
  );

  it("proposes an element_candidates repair with discovered locators", () => {
    const context: RepairContext = {
      ir: ir([{ kind: "navigate", target: "/#/login" }]),
      element: { logicalId: "login.submit", candidates: [testid("login.submit")] },
      discoveredCandidates: [testid("login.signIn", 0)],
      policy: POLICY,
    };
    const draft = proposeRepair(diagnosis, context);
    expect(draft).not.toBeNull();
    expect(draft!.kind).toBe("element_candidates");
    expect(draft!.elementLogicalId).toBe("login.submit");
    expect(draft!.originalCandidates).toHaveLength(1);
    expect(draft!.candidateNewCandidates).toHaveLength(1);
    // Discovered candidates win resolution (higher rank).
    expect(draft!.candidateNewCandidates![0]!.meta.rank).toBeGreaterThan(draft!.originalCandidates![0]!.meta.rank);
    // The test IR is untouched by a locator repair.
    expect(draft!.originalIr).toBeNull();
    expect(draft!.candidateIr).toBeNull();
  });

  it("returns null when no candidates were discovered", () => {
    const context: RepairContext = {
      ir: ir([{ kind: "navigate", target: "/x" }]),
      element: { logicalId: "login.submit", candidates: [testid("login.submit")] },
      discoveredCandidates: [],
    };
    expect(proposeRepair(diagnosis, context)).toBeNull();
  });

  it("returns null when ambiguous discovered candidates cannot resolve", () => {
    const context: RepairContext = {
      ir: ir([{ kind: "navigate", target: "/x" }]),
      element: { logicalId: "login.submit", candidates: [testid("login.submit")] },
      // Two testid candidates at the same rank → ambiguous under "flag".
      discoveredCandidates: [testid("a", 0), testid("b", 0)],
      policy: POLICY,
    };
    expect(proposeRepair(diagnosis, context)).toBeNull();
  });

  it("returns null when the element context is missing", () => {
    const context: RepairContext = {
      ir: ir([{ kind: "navigate", target: "/x" }]),
      element: null,
      discoveredCandidates: [testid("x")],
    };
    expect(proposeRepair(diagnosis, context)).toBeNull();
  });
});

describe("proposeRepair — timing", () => {
  const diagnosis: MaintenanceDiagnosis = diagnoseFailure(evidence({ error: "Test timed out after 30000ms" }));

  it("proposes a timeout-only repair", () => {
    const context: RepairContext = {
      ir: ir([
        { kind: "navigate", target: "/#/login" },
        {
          kind: "assert",
          target: { element: "login.submit" },
          check: "visible",
          provenance: { source: "observed" },
        },
      ]),
      attempt: 1,
    };
    const draft = proposeRepair(diagnosis, context);
    expect(draft).not.toBeNull();
    expect(draft!.kind).toBe("test_timing");
    expect(draft!.originalIr).not.toBeNull();
    expect(draft!.candidateIr).not.toBeNull();
    // Only timeoutMs changed.
    const changedPaths = draft!.changes.map((change) => change.path);
    expect(changedPaths.every((path) => path.endsWith("timeoutMs"))).toBe(true);
  });

  it("returns null when there is no correctable step", () => {
    const context: RepairContext = {
      ir: ir([{ kind: "navigate", target: "/#/login" }]),
      attempt: 1,
    };
    expect(proposeRepair(diagnosis, context)).toBeNull();
  });
});

describe("proposeRepair — non-repairable categories", () => {
  it("NEVER proposes a repair for a functional regression", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "expect(locator).toContainText assertion failed", assertionFailure: true }));
    const draft = proposeRepair(diagnosis, {
      ir: ir([
        { kind: "navigate", target: "/#/login" },
        { kind: "assert", target: { element: "x" }, check: "contains", expected: "y", provenance: { source: "documented" } },
      ]),
      attempt: 1,
    });
    expect(draft).toBeNull();
  });

  it("never proposes a repair for authentication / requirement / environment", () => {
    const cases: Array<[string, DiagnosisEvidence]> = [
      ["authentication", evidence({ error: "401 unauthorized" })],
      ["requirement_changed", evidence({ error: "x", requirementChanged: true })],
      ["environment", evidence({ error: "net::ERR_CONNECTION_REFUSED" })],
    ];
    for (const [, ev] of cases) {
      const diagnosis = diagnoseFailure(ev);
      expect(proposeRepair(diagnosis, { ir: ir([{ kind: "navigate", target: "/x" }]), attempt: 1 })).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------
// Safety invariant
// ---------------------------------------------------------------------------

describe("assertProposalSafe", () => {
  it("accepts a well-formed timing proposal", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "Test timed out" }));
    const draft = proposeRepair(
      diagnosis,
      {
        ir: ir([
          { kind: "navigate", target: "/x" },
          { kind: "assert", target: { element: "a" }, check: "visible", provenance: { source: "observed" } },
        ]),
        attempt: 1,
      },
    )!;
    expect(() => assertProposalSafe(draft)).not.toThrow();
  });

  it("accepts a well-formed locator proposal", () => {
    const diagnosis = diagnoseFailure(evidence({ error: "resolved to 0 elements", locatorFailure: true }));
    const draft = proposeRepair(diagnosis, {
      ir: ir([{ kind: "navigate", target: "/x" }]),
      element: { logicalId: "e", candidates: [testid("old")] },
      discoveredCandidates: [testid("new")],
      policy: POLICY,
    })!;
    expect(() => assertProposalSafe(draft)).not.toThrow();
  });

  it("throws when a timing proposal altered more than timeouts", () => {
    const base = ir([
      { kind: "navigate", target: "/x" },
      { kind: "assert", target: { element: "a" }, check: "visible", provenance: { source: "observed" } },
    ]);
    // A tampered "candidate" that changes the assertion check.
    const tampered = ir([
      { kind: "navigate", target: "/x" },
      { kind: "assert", target: { element: "a" }, check: "hidden", provenance: { source: "observed" } },
    ]);
    expect(() =>
      assertProposalSafe({
        projectId: "p",
        affectedTests: ["TC-001"],
        category: "timing",
        explanation: "x",
        confidence: 0.7,
        kind: "test_timing",
        elementLogicalId: null,
        originalCandidates: null,
        candidateNewCandidates: null,
        originalIr: base,
        candidateIr: tampered,
        changes: [],
      }),
    ).toThrow();
  });

  it("throws when a locator proposal carries an IR change", () => {
    expect(() =>
      assertProposalSafe({
        projectId: "p",
        affectedTests: ["TC-001"],
        category: "locator_changed",
        explanation: "x",
        confidence: 0.8,
        kind: "element_candidates",
        elementLogicalId: "e",
        originalCandidates: [testid("old")],
        candidateNewCandidates: [testid("new")],
        originalIr: ir([{ kind: "navigate", target: "/x" }]),
        candidateIr: ir([{ kind: "navigate", target: "/x" }]),
        changes: [],
      }),
    ).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

describe("proposal lifecycle", () => {
  it("allows proposed → approved/rejected", () => {
    expect(canTransition("proposed", "approved")).toBe(true);
    expect(canTransition("proposed", "rejected")).toBe(true);
  });

  it("allows approved → applied, applied → reverted", () => {
    expect(canTransition("approved", "applied")).toBe(true);
    expect(canTransition("applied", "reverted")).toBe(true);
  });

  it("forbidden transitions throw", () => {
    expect(canTransition("rejected", "approved")).toBe(false);
    expect(canTransition("reverted", "applied")).toBe(false);
    expect(canTransition("proposed", "applied")).toBe(false);
    expect(() => assertTransition("proposed", "applied")).toThrow();
    expect(() => assertTransition("rejected", "approved")).toThrow();
  });

  it("assertTransition passes for legal transitions", () => {
    expect(() => assertTransition("proposed", "approved")).not.toThrow();
    expect(() => assertTransition("applied", "reverted")).not.toThrow();
  });
});
