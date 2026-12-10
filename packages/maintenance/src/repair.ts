import { assertCorrectionsSafe, proposeCorrection } from "@sentinelqa/builder";
import { newId } from "@sentinelqa/core";
import { resolveLocator } from "@sentinelqa/elements";
import type { LocatedCandidate, LocatorPolicy } from "@sentinelqa/elements";
import type { TestIr } from "@sentinelqa/ir";
import {
  REPAIRABLE_CATEGORIES,
  type MaintenanceDiagnosis,
  type RepairChange,
  type RepairProposalDraft,
} from "./contracts.js";

/**
 * Controlled self-healing (instructions §15): produces REVIEWABLE repair
 * proposals for the repairable categories only. Everything else — above all
 * functional regressions — is reported, never healed.
 *
 * Hard constraints (enforced by `assertProposalSafe` and unit-tested):
 * - A proposal never removes assertions, changes expected results, omits steps
 *   or disables tests. Timing repairs touch `timeoutMs` ONLY (builder invariant).
 * - Locator repairs change the ELEMENT REGISTRY candidates, never the test IR.
 * - Every proposal keeps the original state for review and revert.
 */

export interface RepairContext {
  /** The Test IR that failed. */
  ir: TestIr;
  /** Element Registry entry for the element involved (locator repairs). */
  element?: { logicalId: string; candidates: LocatedCandidate[] } | null;
  /**
   * Candidate locators discovered by re-exploration for the failed element
   * (locator repairs). When absent, no locator proposal can be produced.
   */
  discoveredCandidates?: LocatedCandidate[];
  /** Locator policy used to validate discovered candidates resolve cleanly. */
  policy?: LocatorPolicy;
  /** 1-based attempt counter for timing repairs (default 1). */
  attempt?: number;
}

/**
 * Proposes a repair for a diagnosis. Returns null when the category is not
 * repairable (functional regressions and friends are reported, never healed)
 * or when the required context is missing.
 */
export function proposeRepair(diagnosis: MaintenanceDiagnosis, context: RepairContext): RepairProposalDraft | null {
  if (!REPAIRABLE_CATEGORIES.includes(diagnosis.category)) return null;

  if (diagnosis.category === "locator_changed") {
    return proposeLocatorRepair(diagnosis, context);
  }
  // timing
  return proposeTimingRepair(diagnosis, context);
}

/** Locator repair: update the element's candidates to newly discovered ones. */
function proposeLocatorRepair(diagnosis: MaintenanceDiagnosis, context: RepairContext): RepairProposalDraft | null {
  const element = context.element;
  const discovered = context.discoveredCandidates;
  if (element == null || discovered == null || discovered.length === 0) return null;

  // The discovered candidates must resolve cleanly under policy (no ambiguity).
  if (context.policy !== undefined) {
    const resolution = resolveLocator(discovered, context.policy);
    if (resolution.status !== "resolved") return null;
  }

  const maxRank = element.candidates.reduce((max, candidate) => Math.max(max, candidate.meta.rank), -1);
  // Discovered candidates win resolution: they get ranks above the existing ones.
  const ranked: LocatedCandidate[] = discovered.map((candidate, index) => ({
    candidate: candidate.candidate,
    meta: { rank: maxRank + 1 + index, source: "ai", note: "Discovered by maintenance re-exploration" },
  }));

  const changes: RepairChange[] = [{ path: "candidates", before: element.candidates, after: ranked }];

  return {
    projectId: "",
    affectedTests: [diagnosis.testId],
    category: diagnosis.category,
    explanation:
      `The element "${element.logicalId}" could not be located with its registered candidates (locator changed). ` +
      `Maintenance re-exploration discovered ${discovered.length} candidate locator(s). Applying the proposal updates the ` +
      `Element Registry candidates ONLY — the test IR, its assertions and expected results are untouched.`,
    confidence: locatorConfidence(discovered.length),
    kind: "element_candidates",
    elementLogicalId: element.logicalId,
    originalCandidates: element.candidates,
    candidateNewCandidates: ranked,
    originalIr: null,
    candidateIr: null,
    changes,
  };
}

/** Timing repair: raise waitFor/assert timeouts (builder bounded correction). */
function proposeTimingRepair(diagnosis: MaintenanceDiagnosis, context: RepairContext): RepairProposalDraft | null {
  const attempt = context.attempt ?? 1;
  const proposal = proposeCorrection(
    context.ir,
    {
      evidence: {
        testId: diagnosis.testId,
        error: diagnosis.evidence.error,
        assertionFailure: false,
        locatorFailure: false,
      },
      category: "timing",
      explanation: diagnosis.explanation,
    },
    attempt,
  );
  if (proposal === null) return null;

  const changes: RepairChange[] = proposal.changes.map((change) => ({
    path: change.path,
    before: change.before,
    after: change.after,
  }));

  return {
    projectId: "",
    affectedTests: [diagnosis.testId],
    category: "timing",
    explanation: proposal.explanation,
    confidence: 0.7,
    kind: "test_timing",
    elementLogicalId: null,
    originalCandidates: null,
    candidateNewCandidates: null,
    originalIr: context.ir,
    candidateIr: proposal.ir,
    changes,
  };
}

/** Confidence for a locator proposal (more discovered candidates = less sure). */
function locatorConfidence(discoveredCount: number): number {
  if (discoveredCount === 1) return 0.8;
  return Math.max(0.4, 0.8 - 0.15 * (discoveredCount - 1));
}

/**
 * Verifies a proposal respects the self-healing invariant. Throws when the
 * candidate would touch anything it must not.
 */
export function assertProposalSafe(draft: RepairProposalDraft): void {
  if (draft.kind === "test_timing") {
    if (draft.originalIr === null || draft.candidateIr === null) {
      throw new Error("Timing proposal is missing IR snapshots");
    }
    // The builder invariant: only waitFor/assert timeoutMs may differ.
    assertCorrectionsSafe(draft.originalIr, draft.candidateIr);
    return;
  }
  // element_candidates: the test IR must be untouched (null), and the repair
  // must carry both the original and the new candidate sets.
  if (draft.originalIr !== null || draft.candidateIr !== null) {
    throw new Error("Locator proposal must not modify the test IR");
  }
  if (draft.originalCandidates === null || draft.candidateNewCandidates === null) {
    throw new Error("Locator proposal is missing candidate snapshots");
  }
}

/** Creates a proposal id + timestamps (pure helper for callers). */
export function proposalIdentity(): { id: string; now: string } {
  const now = new Date().toISOString();
  return { id: newId("prop"), now };
}
