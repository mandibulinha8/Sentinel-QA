import type { TestIr } from "@sentinelqa/ir";
import type { CoverageReport, EstimatedCoverage, ObservedCoverage } from "./contracts.js";

/**
 * Coverage analysis (instructions §14): observed measurements and AI estimates
 * are computed and reported SEPARATELY — observed coverage comes only from
 * real artifacts (tests' requirement references, KB graph references), never
 * invented; estimates are explicitly labelled and never mixed in.
 */

export interface CoverageInput {
  /** Tests of the suite under evaluation. */
  tests: readonly TestIr[];
  /** All requirement ids of the project (from the repository). */
  knownRequirements: readonly string[];
  /**
   * KB graph references (optional): state node ids and transition ids the
   * tests exercise. When unavailable, observed counts stay 0 (never guessed).
   */
  kb?: {
    /** Logical ids of state nodes exercised by tests (e.g. via flow steps). */
    statesReferencedByTests: readonly string[];
    /** Logical ids of transitions exercised by tests. */
    transitionsReferencedByTests: readonly string[];
  };
  /** Optional AI estimate — clearly labelled, never treated as observed. */
  estimate?: {
    requirementsLikelyCovered: readonly string[];
    confidence: number;
    reason: string;
  };
}

/** Computes the OBSERVED coverage block from real inputs only. */
export function computeObservedCoverage(input: CoverageInput): ObservedCoverage {
  const referenced = new Set<string>();
  for (const test of input.tests) {
    for (const requirement of test.requirements) referenced.add(requirement);
  }
  const known = new Set(input.knownRequirements);
  const requirementsCovered = [...referenced].filter((id) => known.has(id)).sort();
  const requirementsUncovered = [...known].filter((id) => !referenced.has(id)).sort();
  return {
    requirementsCovered,
    requirementsUncovered,
    requirementsTotal: known.size,
    statesReferenced: input.kb?.statesReferencedByTests.length ?? 0,
    transitionsReferenced: input.kb?.transitionsReferencedByTests.length ?? 0,
  };
}

/** Builds the ESTIMATED block (explicitly labelled; unavailable by default). */
export function computeEstimatedCoverage(input: CoverageInput): EstimatedCoverage {
  if (input.estimate === undefined) {
    return {
      available: false,
      reason: "No AI estimate provided — coverage is reported from observed measurements only.",
    };
  }
  return {
    available: true,
    reason: input.estimate.reason,
    estimate: {
      requirementsLikelyCovered: [...input.estimate.requirementsLikelyCovered].sort(),
      confidence: input.estimate.confidence,
    },
  };
}

/** Full coverage report (observed + estimated kept strictly separate). */
export function computeCoverage(input: CoverageInput): CoverageReport {
  return {
    observed: computeObservedCoverage(input),
    estimated: computeEstimatedCoverage(input),
  };
}