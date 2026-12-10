import { z } from "zod";

/**
 * Test Quality Engine contracts (instructions §14).
 *
 * The engine evaluates the REAL quality of generated tests through executed
 * checks — never invented metrics. Coverage distinguishes observed measurements
 * from AI estimates, and mutation testing verifies that tests detect incorrect
 * behaviour (not merely that they pass).
 */

// ---------------------------------------------------------------------------
// Individual check results
// ---------------------------------------------------------------------------

export const CHECK_CATEGORIES = [
  "schema",
  "static",
  "type",
  "locator",
  "assertion",
  "execution",
  "flakiness",
  "isolation",
  "coverage",
  "mutation",
] as const;
export type CheckCategory = (typeof CHECK_CATEGORIES)[number];

export const CHECK_STATUSES = ["pass", "fail", "warn", "skip", "error"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];

/** One executed quality check with its real evidence. */
export interface QualityCheck {
  id: string;
  category: CheckCategory;
  name: string;
  status: CheckStatus;
  /** Human-readable detail (what was found). */
  detail: string;
  /** Test ids affected by this check (when applicable). */
  testIds?: string[];
  /** Raw evidence supporting the verdict (never invented). */
  evidence?: unknown;
}

// ---------------------------------------------------------------------------
// Suite quality report
// ---------------------------------------------------------------------------

export interface SuiteQualitySummary {
  totalChecks: number;
  passed: number;
  failed: number;
  warned: number;
  /** 0..1 aggregate quality score derived from the real checks above. */
  score: number;
}

export interface SuiteQualityReport {
  projectId: string;
  suite: string;
  generatedAt: string;
  /** Number of tests evaluated in this suite. */
  testCount: number;
  checks: QualityCheck[];
  summary: SuiteQualitySummary;
  /** Coverage block (observed vs estimated separated). */
  coverage: CoverageReport;
}

// ---------------------------------------------------------------------------
// Coverage (observed vs estimated — instructions §14)
// ---------------------------------------------------------------------------

/** Observed coverage is measured from real artifacts (never estimated). */
export interface ObservedCoverage {
  /** Requirement ids covered by at least one test. */
  requirementsCovered: string[];
  requirementsUncovered: string[];
  requirementsTotal: number;
  /** KB state nodes referenced by tests (when the graph is available). */
  statesReferenced: number;
  /** KB transition edges referenced by tests (when available). */
  transitionsReferenced: number;
}

/** AI/estimate coverage is clearly labelled and never mixed with observed. */
export interface EstimatedCoverage {
  available: boolean;
  reason: string;
  estimate?: {
    requirementsLikelyCovered: string[];
    confidence: number;
  };
}

export interface CoverageReport {
  observed: ObservedCoverage;
  estimated: EstimatedCoverage;
}

// ---------------------------------------------------------------------------
// Repeated execution + flakiness (instructions §14)
// ---------------------------------------------------------------------------

export interface RepeatedRunSummary {
  /** Test id → per-run status ("passed"/"failed"/"skipped"). */
  runs: Record<string, Array<"passed" | "failed" | "skipped">>;
  totalRuns: number;
}

export interface FlakinessResult {
  testId: string;
  runs: number;
  passed: number;
  failed: number;
  /** True when the outcome varies across identical runs. */
  flaky: boolean;
}

// ---------------------------------------------------------------------------
// Mutation testing (instructions §14)
// ---------------------------------------------------------------------------

/** A controlled source mutation injected into the target app. */
export interface SourceMutation {
  id: string;
  description: string;
  /** File path relative to the target app root. */
  file: string;
  /** Exact substring to replace (must occur exactly once). */
  find: string;
  /** Replacement substring. */
  replaceWith: string;
}

export interface MutationOutcome {
  mutation: SourceMutation;
  /** Baseline suite passed before mutation (a true detection signal). */
  baselinePassed: boolean;
  /** The mutated suite failed at least one test → mutation detected. */
  detected: boolean;
  /** Test ids that failed against the mutation. */
  detectedBy: string[];
  /** True when the mutation could not be applied (find string missing). */
  applicationFailed: boolean;
}

// ---------------------------------------------------------------------------
// Zod schemas for persisted report transport (server/API boundary)
// ---------------------------------------------------------------------------

export const qualityCheckSchema = z.object({
  id: z.string().min(1),
  category: z.enum(CHECK_CATEGORIES),
  name: z.string().min(1),
  status: z.enum(CHECK_STATUSES),
  detail: z.string(),
  testIds: z.array(z.string().min(1)).optional(),
  evidence: z.unknown().optional(),
});

export const suiteQualityReportSchema = z.object({
  projectId: z.string().min(1),
  suite: z.string().min(1),
  generatedAt: z.string().min(1),
  testCount: z.number().int().nonnegative(),
  checks: z.array(qualityCheckSchema),
  summary: z.object({
    totalChecks: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    warned: z.number().int().nonnegative(),
    score: z.number().min(0).max(1),
  }),
  coverage: z.object({
    observed: z.object({
      requirementsCovered: z.array(z.string()),
      requirementsUncovered: z.array(z.string()),
      requirementsTotal: z.number().int().nonnegative(),
      statesReferenced: z.number().int().nonnegative(),
      transitionsReferenced: z.number().int().nonnegative(),
    }),
    estimated: z.object({
      available: z.boolean(),
      reason: z.string(),
      estimate: z
        .object({ requirementsLikelyCovered: z.array(z.string()), confidence: z.number().min(0).max(1) })
        .optional(),
    }),
  }),
});
