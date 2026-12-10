import { z } from "zod";
import type { LocatedCandidate } from "@sentinelqa/elements";
import type { TestIr } from "@sentinelqa/ir";

/**
 * Intelligent Maintenance contracts (instructions §15).
 *
 * Two hard rules govern everything here:
 *  1. The ORIGINAL failure is never hidden — every diagnosis keeps the raw
 *     error and the evidence that produced the verdict.
 *  2. Self-healing is a bounded MAINTENANCE process: repairs are proposals
 *     that must be reviewed/approved/reverted, and they NEVER remove
 *     assertions, change expected results, omit steps or disable tests.
 */

// ---------------------------------------------------------------------------
// Failure categories (the full §15 list)
// ---------------------------------------------------------------------------

export const MAINTENANCE_CATEGORIES = [
  "locator_changed",
  "functional_regression",
  "environment",
  "authentication",
  "test_data",
  "timing",
  "flaky",
  "requirement_changed",
  "unknown",
] as const;
export type MaintenanceCategory = (typeof MAINTENANCE_CATEGORIES)[number];

/** Categories for which a controlled self-healing proposal is possible. */
export const REPAIRABLE_CATEGORIES: readonly MaintenanceCategory[] = ["locator_changed", "timing"];

// ---------------------------------------------------------------------------
// Diagnosis (classified failure + evidence)
// ---------------------------------------------------------------------------

/** Rich evidence gathered for a diagnosis (any subset may be present). */
export interface DiagnosisEvidence {
  testId: string;
  /** Raw runner error text — ALWAYS retained (the original failure is never hidden). */
  error: string;
  assertionFailure: boolean;
  locatorFailure: boolean;
  /** Playwright trace reference (path/url) when available. */
  trace?: string | null;
  /** Screenshot path/url captured at failure when available. */
  screenshot?: string | null;
  /** DOM snapshot at failure when available. */
  domSnapshot?: string | null;
  /** Network log entries when available. */
  networkLog?: string[] | null;
  /** Console log entries when available. */
  consoleLog?: string[] | null;
  /** Previous run outcomes for this test (history) when available. */
  previousRuns?: Array<{ status: string; at: string }> | null;
  /** Registered candidates of the element involved (locator context). */
  elementCandidates?: LocatedCandidate[] | null;
  /** True when the associated requirement changed since the test was built. */
  requirementChanged?: boolean | null;
}

export interface MaintenanceDiagnosis {
  testId: string;
  category: MaintenanceCategory;
  /** Confidence in the category verdict (0..1), derived from evidence strength. */
  confidence: number;
  explanation: string;
  evidence: DiagnosisEvidence;
  /** Whether a controlled self-healing proposal is possible for this category. */
  repairable: boolean;
}

// ---------------------------------------------------------------------------
// Repair proposals (self-healing as a reviewable maintenance process)
// ---------------------------------------------------------------------------

export const PROPOSAL_STATUSES = ["proposed", "approved", "rejected", "applied", "reverted"] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** What a repair proposal changes. */
export const REPAIR_KINDS = ["element_candidates", "test_timing"] as const;
export type RepairKind = (typeof REPAIR_KINDS)[number];

/** One field-level change described by a proposal (original vs candidate). */
export interface RepairChange {
  path: string;
  before: unknown;
  after: unknown;
}

export interface ValidationOutcome {
  /** True when the proposal was validated by re-executing affected tests. */
  validated: boolean;
  /** True when the affected tests passed after applying the candidate. */
  passed: boolean;
  details: string;
}

export interface RepairProposal {
  id: string;
  projectId: string;
  /** Tests affected by this repair (the failed test + any sharing the element). */
  affectedTests: string[];
  category: MaintenanceCategory;
  /** Human-readable explanation of WHY the repair is proposed. */
  explanation: string;
  /** Confidence in the proposed repair (0..1). */
  confidence: number;
  kind: RepairKind;
  /** Element logical id targeted (element_candidates kind). */
  elementLogicalId: string | null;
  /** Original registered candidates (element_candidates) — kept for revert. */
  originalCandidates: LocatedCandidate[] | null;
  /** Proposed new candidates (element_candidates). */
  candidateNewCandidates: LocatedCandidate[] | null;
  /** Original Test IR (test_timing) — kept for revert. */
  originalIr: TestIr | null;
  /** Corrected Test IR (test_timing) — timeouts only, assertions immutable. */
  candidateIr: TestIr | null;
  changes: RepairChange[];
  /** Validation result (null until the proposal is validated by execution). */
  validation: ValidationOutcome | null;
  status: ProposalStatus;
  createdAt: string;
  updatedAt: string;
}

/** Input for creating a repair proposal (before id/timestamps/validation). */
export interface RepairProposalDraft {
  projectId: string;
  affectedTests: string[];
  category: MaintenanceCategory;
  explanation: string;
  confidence: number;
  kind: RepairKind;
  elementLogicalId: string | null;
  originalCandidates: LocatedCandidate[] | null;
  candidateNewCandidates: LocatedCandidate[] | null;
  originalIr: TestIr | null;
  candidateIr: TestIr | null;
  changes: RepairChange[];
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/** Valid status transitions (the lifecycle state machine). */
const TRANSITIONS: Record<ProposalStatus, readonly ProposalStatus[]> = {
  proposed: ["approved", "rejected"],
  approved: ["applied", "rejected"],
  rejected: [],
  applied: ["reverted"],
  reverted: [],
};

/** True when `from → to` is a legal lifecycle transition. */
export function canTransition(from: ProposalStatus, to: ProposalStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Throws when the transition is illegal (defensive lifecycle guard). */
export function assertTransition(from: ProposalStatus, to: ProposalStatus): void {
  if (!canTransition(from, to)) {
    throw new Error(`Illegal proposal transition: ${from} → ${to} (allowed: ${TRANSITIONS[from].join(", ") || "none"})`);
  }
}

// ---------------------------------------------------------------------------
// Zod schemas (persistence/transport boundary)
// ---------------------------------------------------------------------------

// Candidates/IR are validated upstream (@sentinelqa/elements, @sentinelqa/ir);
// the proposal transport treats them as opaque documents.
export const repairChangeSchema = z.object({
  path: z.string().min(1),
  before: z.unknown(),
  after: z.unknown(),
});

export const validationOutcomeSchema = z.object({
  validated: z.boolean(),
  passed: z.boolean(),
  details: z.string(),
});

export const repairProposalSchema = z.object({
  id: z.string().min(1),
  projectId: z.string().min(1),
  affectedTests: z.array(z.string().min(1)),
  category: z.enum(MAINTENANCE_CATEGORIES),
  explanation: z.string(),
  confidence: z.number().min(0).max(1),
  kind: z.enum(REPAIR_KINDS),
  elementLogicalId: z.string().nullable(),
  originalCandidates: z.array(z.unknown()).nullable(),
  candidateNewCandidates: z.array(z.unknown()).nullable(),
  originalIr: z.unknown().nullable(),
  candidateIr: z.unknown().nullable(),
  changes: z.array(repairChangeSchema),
  validation: validationOutcomeSchema.nullable(),
  status: z.enum(PROPOSAL_STATUSES),
  createdAt: z.string().min(1),
  updatedAt: z.string().min(1),
});
export type RepairProposalSerialized = z.infer<typeof repairProposalSchema>;
