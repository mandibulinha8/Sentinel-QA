import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ValidationError } from "@sentinelqa/core";
import { createDesignRepository, createElementsRepository, createTestRunsRepository, createTestsRepository } from "@sentinelqa/db";
import type { LocatorPolicy } from "@sentinelqa/elements";
import { parseTestIr, type TestIr } from "@sentinelqa/ir";
import {
  buildSuiteQualityReport,
  collectRepeatedRuns,
  type IsolationInput,
  type RepeatedRunSummary,
  type SuiteQualityReport,
} from "@sentinelqa/quality";
import { runSuite, type RunSuiteOptions, type RunSuiteResult } from "@sentinelqa/runner";
import type { JobManager } from "@sentinelqa/runtime";
import { z } from "zod";

/**
 * The "quality" job handler (instructions §14, Phase 8): produces a REAL
 * quality report per suite — executed, never invented.
 *
 * Pipeline: load persisted tests → static analysis (schema/assertions/sleeps/
 * duplicates/unnecessary steps/locators) → observed coverage → repeated suite
 * execution (flakiness) → optional isolation analysis → aggregated report.
 *
 * Mutation testing lives in @sentinelqa/quality (runMutationTests) because it
 * requires altering the TARGET application source and re-running the suite —
 * callers (acceptance script, maintenance flows) orchestrate it directly with
 * explicit read/write hooks; this job stays execution-focused.
 */

export const qualityParamsSchema = z.object({
  /** Directory of the compiled Playwright project (must exist). */
  projectDir: z.string().min(1),
  /** Restrict analysis + execution to one suite (default: every suite). */
  suite: z.string().min(1).optional(),
  /** Repeated identical executions for the flakiness verdict (>= 2 needed). */
  repeats: z.number().int().min(1).max(10).default(2),
  /** Run each test alone and compare with the suite outcome. */
  isolation: z.boolean().default(false),
  /** Per-run wall-clock limit (ms). */
  runTimeoutMs: z.number().int().positive().optional(),
});
export type QualityParams = z.infer<typeof qualityParamsSchema>;

export interface QualityJobDeps {
  db: DatabaseSync;
  policy: LocatorPolicy;
  /**
   * Suite execution implementation (default: the real @sentinelqa/runner).
   * Injectable so unit tests can exercise the analysis pipeline without a
   * real Playwright project; the acceptance script uses the real runner.
   */
  runSuiteImpl?: (options: RunSuiteOptions) => Promise<RunSuiteResult>;
}

/** Maps a Playwright result status to the quality engine's run status. */
function toRunStatus(status: string): "passed" | "failed" | "skipped" {
  // "flaky" within a single run means the test failed at least once (retried
  // to pass) — conservatively counted as a failure for cross-run analysis.
  if (status === "passed") return "passed";
  if (status === "skipped") return "skipped";
  return "failed";
}

export function registerQualityHandler(manager: JobManager, deps: QualityJobDeps): void {
  manager.registerHandler("quality", async (ctx) => {
    const parsed = qualityParamsSchema.safeParse(ctx.params);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid quality parameters (missing/invalid: ${paths})`);
    }
    if (ctx.projectId === null) {
      throw new ValidationError("Quality jobs require a projectId");
    }
    const params = parsed.data;
    const projectId = ctx.projectId;
    const executeSuite = deps.runSuiteImpl ?? runSuite;

    if (!existsSync(params.projectDir)) {
      throw new ValidationError(`Compiled project directory does not exist: ${params.projectDir}`);
    }

    const testsRepo = createTestsRepository(deps.db);
    const design = createDesignRepository(deps.db);
    const elementsRepo = createElementsRepository(deps.db, deps.policy);
    const runsRepo = createTestRunsRepository(deps.db);

    // -- 1. Load tests (persisted IRs) --------------------------------------
    const records = testsRepo
      .listTests(projectId)
      .filter((record) => params.suite === undefined || record.suite === params.suite);
    if (records.length === 0) {
      throw new ValidationError(
        params.suite !== undefined
          ? `No tests found for suite "${params.suite}"`
          : "No tests found for this project — build tests first",
      );
    }

    // Parse defensively: invalid documents stay in the raw list so the schema
    // check flags them with real evidence instead of the job crashing.
    const irs = new Map<string, TestIr>();
    const parsedTests: TestIr[] = [];
    for (const record of records) {
      try {
        const ir = parseTestIr(record.ir);
        irs.set(record.id, ir);
        parsedTests.push(ir);
      } catch {
        // invalid IR: flagged by the schema check (raw documents below)
      }
    }
    const rawDocuments: unknown[] = records.map((record) => record.ir);

    ctx.checkpoint();
    ctx.report({ quality: { phase: "loaded", tests: records.length, suite: params.suite ?? null } });

    // -- 2. Static analysis (real generated sources when available) ---------
    const sources: Record<string, string> = {};
    for (const record of records) {
      const specPath = join(params.projectDir, "tests", record.suite, `${record.id}.spec.ts`);
      if (existsSync(specPath)) {
        try {
          sources[record.id] = readFileSync(specPath, "utf8");
        } catch {
          // unreadable source: sleep detection degrades gracefully
        }
      }
    }

    const elementInputs = elementsRepo.listByProject(projectId);
    const elementsMap = new Map(elementInputs.map((element) => [element.logicalId, element.candidates]));

    ctx.report({ quality: { phase: "static", sources: Object.keys(sources).length } });

    // -- 3. Observed coverage (tests + project requirements) -----------------
    const knownRequirements = design.listRequirements(projectId).map((requirement) => requirement.id);

    // -- 4. Repeated execution (flakiness) -----------------------------------
    const runTimeoutOptions = params.runTimeoutMs !== undefined ? { timeoutMs: params.runTimeoutMs } : {};
    const perRun: Array<Record<string, "passed" | "failed" | "skipped">> = [];

    for (let index = 0; index < params.repeats; index++) {
      await ctx.checkpoint();
      ctx.report({ quality: { phase: "executing", run: index + 1, repeats: params.repeats } });
      const run = await executeSuite({
        projectDir: params.projectDir,
        repository: runsRepo,
        projectId,
        ...(params.suite !== undefined ? { suite: `tests/${params.suite}` } : {}),
        ...runTimeoutOptions,
      });
      const perTest: Record<string, "passed" | "failed" | "skipped"> = {};
      for (const result of run.results) {
        if (result.testId === null) continue;
        perTest[result.testId] = toRunStatus(result.status);
      }
      perRun.push(perTest);
    }

    const repeatedRuns: RepeatedRunSummary = collectRepeatedRuns(perRun);

    // -- 5. Isolation (optional): each test alone vs inside the suite --------
    let isolationInput: IsolationInput | undefined;
    if (params.isolation) {
      ctx.report({ quality: { phase: "isolation" } });
      const suiteRun = perRun[perRun.length - 1] ?? {};
      const individual: Record<string, "passed" | "failed" | "skipped"> = {};
      for (const record of records) {
        const ir = irs.get(record.id);
        if (ir === undefined) continue;
        const specPath = `tests/${ir.suite}/${record.id}.spec.ts`;
        if (!existsSync(join(params.projectDir, specPath))) continue;
        await ctx.checkpoint();
        const run = await executeSuite({ projectDir: params.projectDir, suite: specPath, ...runTimeoutOptions });
        const anyFailed = run.results.some((result) => result.status === "failed" || result.status === "flaky");
        const allPassed = run.results.length > 0 && run.results.every((result) => result.status === "passed");
        individual[record.id] = anyFailed ? "failed" : allPassed ? "passed" : "skipped";
      }
      isolationInput = { individual, inSuite: suiteRun };
    }

    // -- 6. Assemble the report ----------------------------------------------
    ctx.report({ quality: { phase: "assembling" } });
    const report: SuiteQualityReport = buildSuiteQualityReport({
      projectId,
      suite: params.suite ?? "all",
      tests: parsedTests,
      // Raw documents feed the schema check (invalid IRs get flagged).
      schemaInputs: rawDocuments,
      sources,
      locator: {
        tests: parsedTests,
        elements: elementsMap,
        policy: deps.policy,
      },
      repeatedRuns,
      ...(isolationInput !== undefined ? { isolation: isolationInput } : {}),
      coverage: { tests: parsedTests, knownRequirements },
    });

    ctx.report({
      quality: {
        phase: "finished",
        repeats: params.repeats,
        isolation: params.isolation,
        report,
      },
    });
    ctx.log.info({ tests: records.length, repeats: params.repeats, score: report.summary.score }, "quality job finished");
  });
}
