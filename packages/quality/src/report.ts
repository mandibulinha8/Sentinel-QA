import type { TestIr } from "@sentinelqa/ir";
import type { QualityCheck, SuiteQualityReport, SuiteQualitySummary } from "./contracts.js";
import { computeCoverage, type CoverageInput } from "./coverage.js";
import { analyzeFlakiness, analyzeIsolation, type IsolationInput } from "./flakiness.js";
import { analyzeMutations } from "./mutation.js";
import type { MutationOutcome, RepeatedRunSummary } from "./contracts.js";
import { runStaticAnalysis, type LocatorValidationInput } from "./static.js";

/**
 * Suite quality report assembly (instructions §14): combines every executed
 * analysis into ONE report per suite. The score is derived ONLY from the real
 * checks above (pass = 1, warn = 0.5, fail = 0) — never invented.
 */

export interface SuiteQualityInput {
  projectId: string;
  suite: string;
  tests: readonly TestIr[];
  /** Generated source per test id (for sleep detection in real output). */
  sources?: Record<string, string>;
  /** Locator validation input (registry subset + policy). */
  locator?: LocatorValidationInput;
  /** Raw documents for the schema check (may include invalid IRs). */
  schemaInputs?: readonly unknown[];
  /** Repeated-run outcomes (when repeated execution was performed). */
  repeatedRuns?: RepeatedRunSummary;
  /** Isolation outcomes (when isolated runs were performed). */
  isolation?: IsolationInput;
  /** Mutation outcomes (when mutation testing was performed). */
  mutationOutcomes?: readonly MutationOutcome[];
  /** Coverage inputs (observed requirement ids etc.). */
  coverage?: CoverageInput;
}

/** Aggregates checks into the summary block (deterministic scoring). */
export function summarize(checks: readonly QualityCheck[]): SuiteQualitySummary {
  let passed = 0;
  let failed = 0;
  let warned = 0;
  for (const check of checks) {
    if (check.status === "pass") passed += 1;
    else if (check.status === "fail") failed += 1;
    else if (check.status === "warn") warned += 1;
  }
  const totalChecks = checks.length;
  // skip/error are neutral for scoring but counted in totalChecks.
  const score = totalChecks === 0 ? 1 : (passed + 0.5 * warned) / totalChecks;
  return { totalChecks, passed, failed, warned, score };
}

/** Builds the full suite quality report from whatever analyses were run. */
export function buildSuiteQualityReport(input: SuiteQualityInput): SuiteQualityReport {
  const checks: QualityCheck[] = [];

  // 1. Static analysis (always — pure, no execution required).
  checks.push(
    ...runStaticAnalysis({
      tests: input.tests,
      sources: input.sources,
      locator: input.locator,
      ...(input.schemaInputs !== undefined ? { schemaInputs: input.schemaInputs } : {}),
    }),
  );

  // 2. Flakiness (only when repeated runs were actually performed).
  if (input.repeatedRuns !== undefined) {
    checks.push(...analyzeFlakiness(input.repeatedRuns));
  }

  // 3. Isolation (only when isolated runs were actually performed).
  if (input.isolation !== undefined) {
    checks.push(...analyzeIsolation(input.isolation));
  }

  // 4. Mutation testing (only when mutations were actually executed).
  if (input.mutationOutcomes !== undefined) {
    checks.push(...analyzeMutations(input.mutationOutcomes));
  }

  const coverage = computeCoverage(
    input.coverage ?? { tests: input.tests, knownRequirements: collectRequirements(input.tests) },
  );

  return {
    projectId: input.projectId,
    suite: input.suite,
    generatedAt: new Date().toISOString(),
    testCount: input.tests.length,
    checks,
    summary: summarize(checks),
    coverage,
  };
}

/** Derives the known requirement list from the tests themselves (fallback). */
function collectRequirements(tests: readonly TestIr[]): string[] {
  const seen = new Set<string>();
  for (const test of tests) {
    for (const requirement of test.requirements) seen.add(requirement);
  }
  return [...seen];
}
