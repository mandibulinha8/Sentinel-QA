import type { QualityCheck } from "./contracts.js";
import type { FlakinessResult, RepeatedRunSummary } from "./contracts.js";

/**
 * Repeated execution + flakiness + isolation (instructions §14).
 *
 * Pure aggregation over REAL run outcomes supplied by the caller (each run is
 * an actual execution of the compiled suite — outcomes are never invented).
 */

export type RunStatus = "passed" | "failed" | "skipped";

/** Collects per-test outcomes across repeated identical runs. */
export function collectRepeatedRuns(runs: ReadonlyArray<Record<string, RunStatus>>): RepeatedRunSummary {
  const summary: Record<string, Array<RunStatus>> = {};
  let totalRuns = 0;
  for (const run of runs) {
    totalRuns += 1;
    for (const [testId, status] of Object.entries(run)) {
      const entry = summary[testId];
      if (entry === undefined) summary[testId] = [status];
      else entry.push(status);
    }
  }
  return { runs: summary, totalRuns };
}

/**
 * Flakiness verdict per test: outcomes must be identical across runs.
 * Skipped runs are excluded from the verdict (a test that never runs in some
 * runs is a different signal, not flakiness per se).
 */
export function computeFlakiness(summary: RepeatedRunSummary): FlakinessResult[] {
  const results: FlakinessResult[] = [];
  for (const [testId, statuses] of Object.entries(summary.runs)) {
    const considered = statuses.filter((status) => status !== "skipped");
    const passed = considered.filter((status) => status === "passed").length;
    const failed = considered.filter((status) => status === "failed").length;
    results.push({
      testId,
      runs: considered.length,
      passed,
      failed,
      // Flaky = the outcome varies (both passed and failed at least once).
      flaky: passed > 0 && failed > 0,
    });
  }
  return results;
}

/** Aggregated flakiness check for the suite report. */
export function analyzeFlakiness(summary: RepeatedRunSummary): QualityCheck[] {
  const results = computeFlakiness(summary);
  const flaky = results.filter((result) => result.flaky).map((result) => result.testId);
  return [
    {
      id: "flakiness",
      category: "flakiness",
      name: "Stable outcomes across repeated runs",
      status: flaky.length === 0 ? "pass" : "warn",
      detail:
        flaky.length === 0
          ? `All ${results.length} test(s) produced identical outcomes across ${summary.totalRuns} run(s)`
          : `Flaky tests (outcomes vary): ${flaky.join(", ")}`,
      testIds: flaky.length > 0 ? flaky : undefined,
      evidence: results,
    },
  ];
}

/**
 * Isolation check (instructions §14): a test is isolated when it passes in
 * both contexts — alone and as part of the full suite. A test that only fails
 * inside the suite depends on state leaked by earlier tests.
 */
export interface IsolationInput {
  /** Outcome of running each test alone. */
  individual: Record<string, RunStatus>;
  /** Outcome of each test inside the full-suite run. */
  inSuite: Record<string, RunStatus>;
}

export function analyzeIsolation(input: IsolationInput): QualityCheck[] {
  const leaky: string[] = [];
  for (const [testId, suiteStatus] of Object.entries(input.inSuite)) {
    const aloneStatus = input.individual[testId];
    if (aloneStatus === "passed" && suiteStatus === "failed") leaky.push(testId);
  }
  return [
    {
      id: "isolation",
      category: "isolation",
      name: "Tests are independent of execution order/state",
      status: leaky.length === 0 ? "pass" : "fail",
      detail:
        leaky.length === 0
          ? "Every test passes both alone and inside the suite"
          : `Tests failing only inside the suite (state leakage suspected): ${leaky.join(", ")}`,
      testIds: leaky,
      evidence: { individual: input.individual, inSuite: input.inSuite },
    },
  ];
}