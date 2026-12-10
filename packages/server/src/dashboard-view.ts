import type { ServerDeps } from "./types.js";

/**
 * Dashboard aggregation (instructions §16, Phase 10): a single real-time view
 * of the automation state — projects, tests, executions, failures, flakiness,
 * pending maintenance proposals and requirement coverage. Every number comes
 * from real persisted data (no invented metrics); absent repositories degrade
 * to zeroes rather than fabricating values.
 */

export interface DashboardRunSummary {
  id: string;
  projectId: string | null;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** Sum of per-result durations (ms) — measured execution time. */
  durationMs: number;
}

export interface DashboardFlakyTest {
  testId: string;
  title: string;
  /** Number of recent results considered. */
  results: number;
  passed: number;
  failed: number;
  flaky: number;
}

export interface DashboardView {
  projects: { total: number };
  tests: { total: number; byStatus: Record<string, number> };
  runs: {
    total: number;
    totals: { passed: number; failed: number; flaky: number; skipped: number };
    recent: DashboardRunSummary[];
  };
  flaky: DashboardFlakyTest[];
  maintenance: { proposed: number; approved: number; applied: number; reverted: number; rejected: number };
  coverage: { requirementsTotal: number; requirementsCovered: number };
  ai: { totalCalls: number; okCalls: number; errorCalls: number; promptTokens: number; completionTokens: number };
}

const RECENT_RUNS_LIMIT = 10;

export function buildDashboardView(deps: ServerDeps, projectId?: string): DashboardView {
  // -- Projects ----------------------------------------------------------------
  const allProjects = deps.projects.list();
  const scopedProjects = projectId === undefined ? allProjects : allProjects.filter((p) => p.id === projectId);
  const projectIds = new Set(scopedProjects.map((p) => p.id));

  // -- Tests -------------------------------------------------------------------
  let testsTotal = 0;
  const testsByStatus: Record<string, number> = {};
  const coveredRequirements = new Set<string>();
  if (deps.tests !== undefined) {
    for (const project of scopedProjects) {
      for (const record of deps.tests.listTests(project.id)) {
        testsTotal += 1;
        testsByStatus[record.status] = (testsByStatus[record.status] ?? 0) + 1;
        // Requirement coverage: requirements referenced by the test IR.
        const ir = record.ir as { requirements?: string[] };
        for (const requirement of ir.requirements ?? []) coveredRequirements.add(requirement);
      }
    }
  }

  // -- Requirements (coverage denominator) ------------------------------------
  let requirementsTotal = 0;
  if (deps.design !== undefined) {
    for (const project of scopedProjects) {
      requirementsTotal += deps.design.listRequirements(project.id).length;
    }
  }

  // -- Runs + results (executions, failures, flakiness) ------------------------
  let runsTotal = 0;
  const runTotals = { passed: 0, failed: 0, flaky: 0, skipped: 0 };
  const recent: DashboardRunSummary[] = [];
  const flakyAggregates = new Map<string, DashboardFlakyTest>();
  if (deps.testRuns !== undefined) {
    const runs = deps.testRuns.listRuns(projectId === undefined ? {} : { projectId });
    runsTotal = runs.length;
    // Most recent runs first (listRuns order is insertion order; reverse for recency).
    for (const run of [...runs].reverse().slice(0, RECENT_RUNS_LIMIT)) {
      const results = deps.testRuns.listResults(run.id);
      const summary: DashboardRunSummary = {
        id: run.id,
        projectId: run.projectId,
        status: run.status,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        passed: 0,
        failed: 0,
        flaky: 0,
        skipped: 0,
        durationMs: 0,
      };
      for (const result of results) {
        if (result.status === "passed") summary.passed += 1;
        else if (result.status === "failed") summary.failed += 1;
        else if (result.status === "flaky") summary.flaky += 1;
        else if (result.status === "skipped") summary.skipped += 1;
        summary.durationMs += result.durationMs ?? 0;
        runTotals[result.status === "passed" ? "passed" : result.status === "failed" ? "failed" : result.status === "flaky" ? "flaky" : "skipped"] += 1;
        // Flakiness aggregation per test (across the recent window).
        if (result.testId !== null) {
          const key = result.testId;
          const aggregate = flakyAggregates.get(key) ?? { testId: key, title: result.title, results: 0, passed: 0, failed: 0, flaky: 0 };
          aggregate.results += 1;
          if (result.status === "passed") aggregate.passed += 1;
          else if (result.status === "failed") aggregate.failed += 1;
          else if (result.status === "flaky") aggregate.flaky += 1;
          flakyAggregates.set(key, aggregate);
        }
      }
      recent.push(summary);
    }
  }

  // Flaky tests: those with BOTH passes and failures (or flaky outcomes) recently.
  const flaky = [...flakyAggregates.values()].filter((aggregate) => aggregate.passed > 0 && (aggregate.failed > 0 || aggregate.flaky > 0));

  // -- Maintenance proposals --------------------------------------------------
  const maintenance = { proposed: 0, approved: 0, applied: 0, reverted: 0, rejected: 0 };
  if (deps.maintenance !== undefined) {
    for (const project of scopedProjects) {
      for (const proposal of deps.maintenance.listProposals(project.id)) {
        maintenance[proposal.status] += 1;
      }
    }
  }

  // -- AI activity -------------------------------------------------------------
  const aiSummary = deps.aiCalls.summarize();

  return {
    projects: { total: scopedProjects.length },
    tests: { total: testsTotal, byStatus: testsByStatus },
    runs: { total: runsTotal, totals: runTotals, recent },
    flaky,
    maintenance,
    coverage: {
      requirementsTotal,
      requirementsCovered: [...coveredRequirements].filter((requirement) =>
        // Count only requirements that exist in the project's requirement set.
        scopedProjects.some((project) => deps.design?.getRequirement(project.id, requirement) !== undefined),
      ).length,
    },
    ai: {
      totalCalls: aiSummary.totalCalls,
      okCalls: aiSummary.okCalls,
      errorCalls: aiSummary.errorCalls,
      promptTokens: aiSummary.promptTokens,
      completionTokens: aiSummary.completionTokens,
    },
  };
}
