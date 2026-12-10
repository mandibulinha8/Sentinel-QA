import { spawnSync } from "node:child_process";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ValidationError } from "@sentinelqa/core";
import type { AiService } from "@sentinelqa/ai";
import { compileProject } from "@sentinelqa/compiler";
import { createDesignRepository, createElementsRepository, createTestRunsRepository, createTestsRepository } from "@sentinelqa/db";
import type { LocatorPolicy } from "@sentinelqa/elements";
import { buildFromCase, classifyRunFailures, evaluateTestQuality, proposeCorrection, type BuildContext, type CaseLike, type CorrectionAttempt } from "@sentinelqa/builder";
import { runSuite } from "@sentinelqa/runner";
import { createKbRepository } from "@sentinelqa/kb";
import type { TestIr } from "@sentinelqa/ir";
import type { JobManager } from "@sentinelqa/runtime";
import { MAX_CORRECTION_ATTEMPTS } from "@sentinelqa/builder";
import { z } from "zod";

/**
 * The "build" job handler (instructions §13, Phase 6): turns APPROVED test
 * cases into executable tests. Pipeline per case: knowledge retrieval →
 * interpretation (AI optional, deterministic fallback) → IR assembly →
 * validation → persistence (draft) → compilation → execution → failure
 * classification → bounded correction (timeouts only) → quality evaluation.
 *
 * Hard constraints: assertions/expected results are never modified; built
 * tests always start as `draft` (the review lifecycle applies to automations
 * too); functional regressions are reported, never healed.
 */

export const buildParamsSchema = z.object({
  /** Approved case ids to build (default: every approved case). */
  caseIds: z.array(z.string().min(1)).optional(),
  /** Target application base URL. */
  startUrl: z.string().min(1),
  /** Suite folder for the generated tests (default "built"). */
  suite: z.string().min(1).optional(),
  /** Output directory of the generated Playwright project (default: temp dir). */
  outputDir: z.string().min(1).optional(),
  /** Compile + execute + bounded corrections (default true; false = build only). */
  execute: z.boolean().default(true),
  /** Skip npm install when the generated project already has node_modules. */
  skipInstall: z.boolean().default(false),
  /** Overall Playwright run wall-clock limit (ms). */
  runTimeoutMs: z.number().int().positive().optional(),
});
export type BuildParams = z.infer<typeof buildParamsSchema>;

export interface BuildJobDeps {
  db: DatabaseSync;
  policy: LocatorPolicy;
  /** When present, AI interpretation enriches case→IR translation (optional). */
  aiService?: AiService;
  /** Root for default output dirs (default: os tmpdir). */
  outputRoot?: string;
}

interface BuiltEntry {
  testCaseId: string;
  ir: TestIr;
  interpretationSource: string;
  justification: string | null;
}

export function registerBuildHandler(manager: JobManager, deps: BuildJobDeps): void {
  manager.registerHandler("build", async (ctx) => {
    const parsed = buildParamsSchema.safeParse(ctx.params);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid build parameters (missing/invalid: ${paths})`);
    }
    if (ctx.projectId === null) {
      throw new ValidationError("Build jobs require a projectId");
    }
    const params = parsed.data;
    const projectId = ctx.projectId;

    const design = createDesignRepository(deps.db);
    const testsRepo = createTestsRepository(deps.db);
    const elementsRepo = createElementsRepository(deps.db, deps.policy);
    const kb = createKbRepository(deps.db);
    const runsRepo = createTestRunsRepository(deps.db);

    ctx.checkpoint();

    // -- 1. Knowledge retrieval (§13.1): approved cases + registry + KB -----
    const approvedCases = design
      .listTestCases(projectId, { status: "approved" })
      .map((record) => record)
      .filter((record) => params.caseIds === undefined || params.caseIds.includes(record.id));
    if (approvedCases.length === 0) {
      throw new ValidationError(
        params.caseIds !== undefined
          ? "No approved test cases match the given ids"
          : "No approved test cases: approve cases in the Designer first",
      );
    }

    const context: BuildContext = {
      baseUrl: params.startUrl,
      elements: elementsRepo.listByProject(projectId).map((element) => ({
        logicalId: element.logicalId,
        role: element.role,
        accessibleName: element.accessibleName,
        description: element.description,
      })),
      pages: kb
        .listNodes({ kind: "page", includeStale: true })
        .filter((node) => node.projectId === projectId && node.urlPattern !== null)
        .map((node) => ({ urlPattern: node.urlPattern!, name: node.name ?? node.urlPattern! })),
      requirements: design.listRequirements(projectId).map((requirement) => ({
        id: requirement.id,
        title: requirement.title,
        description: requirement.description,
      })),
    };
    ctx.log.info({ cases: approvedCases.length, elements: context.elements.length, pages: context.pages.length }, "build job: knowledge retrieved");

    // -- 2. Interpret + assemble + persist each case (§13.2–13.6) -----------
    const built: BuiltEntry[] = [];
    const unbuilt: Array<{ testCaseId: string; reason: string }> = [];
    for (const record of approvedCases) {
      await ctx.checkpoint();
      const testCase = record.testCase as CaseLike;
      const outcome = await buildFromCase(testCase, context, {
        ...(deps.aiService !== undefined
          ? { interpretation: { chat: deps.aiService, correlationId: ctx.correlationId, jobId: ctx.jobId } }
          : {}),
        assemble: {
          ...(params.suite !== undefined ? { suite: params.suite } : {}),
          startUrl: params.startUrl,
          correlationId: ctx.correlationId,
        },
      });
      if ("reason" in outcome) {
        unbuilt.push({ testCaseId: outcome.testCaseId, reason: outcome.reason });
        continue;
      }
      built.push({
        testCaseId: outcome.testCaseId,
        ir: outcome.ir,
        interpretationSource: outcome.interpretationSource,
        justification: outcome.justification,
      });

      // Persist as draft (built automations enter the review lifecycle).
      const existing = testsRepo.getTest(projectId, outcome.ir.id);
      if (existing === undefined) {
        testsRepo.createTest({
          projectId,
          id: outcome.ir.id,
          suite: outcome.ir.suite,
          name: outcome.ir.name,
          ir: outcome.ir,
          status: "draft",
        });
      } else {
        const contentChanged = JSON.stringify(existing.ir) !== JSON.stringify(outcome.ir);
        testsRepo.updateTest(projectId, outcome.ir.id, {
          name: outcome.ir.name,
          ir: outcome.ir,
          ...(contentChanged ? { status: "draft" as const } : {}),
        });
      }
    }

    ctx.report({
      build: {
        phase: "assembled",
        builtCount: built.length,
        unbuilt,
        cases: built.map((entry) => ({ testCaseId: entry.testCaseId, testId: entry.ir.id, interpretationSource: entry.interpretationSource })),
      },
    });
    if (built.length === 0) {
      throw new ValidationError(`No test case could be interpreted: ${unbuilt.map((item) => `${item.testCaseId}: ${item.reason}`).join("; ")}`);
    }

    if (!params.execute) {
      ctx.report({ build: { phase: "finished", built: built.length, unbuilt, executed: false } });
      return;
    }

    // -- 3. Compile (§13.7) --------------------------------------------------
    const outputDir = params.outputDir ?? join(deps.outputRoot ?? tmpdir(), `sentinelqa-build-${ctx.jobId}`);
    const elementInputs = elementsRepo.listByProject(projectId).map((element) => ({
      logicalId: element.logicalId,
      description: element.description,
      candidates: element.candidates,
    }));

    async function compileAll(irs: TestIr[]): Promise<{ ok: boolean; diagnostics: Array<{ severity: string; message: string }> }> {
      const compiled = await compileProject({
        projectName: `SentinelQA build ${ctx.jobId}`,
        outputDir,
        baseUrl: params.startUrl,
        tests: irs,
        elements: elementInputs,
        policy: deps.policy,
      });
      return { ok: compiled.ok, diagnostics: compiled.diagnostics };
    }

    ctx.checkpoint();
    ctx.report({ build: { phase: "compiling", outputDir } });
    let currentIrs = built.map((entry) => entry.ir);
    const compiled = await compileAll(currentIrs);
    if (!compiled.ok) {
      const errors = compiled.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
      throw new ValidationError(`Compilation failed: ${errors.map((diagnostic) => diagnostic.message).join("; ")}`);
    }

    // -- 4. Install dependencies (once) -------------------------------------
    if (!params.skipInstall) {
      const install = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
        cwd: outputDir,
        stdio: "pipe",
        shell: true,
        timeout: 300_000,
      });
      if (install.status !== 0) {
        throw new ValidationError(`npm install in the generated project failed: ${install.stderr?.toString().slice(0, 500) ?? ""}`);
      }
    }

    // -- 5. Execute (§13.8) + classify (§13.9) + bounded correction (§13.10) -
    async function executeAll(): Promise<{ outcome: string; results: Array<{ testId: string | null; status: string; error: string | null }> }> {
      await ctx.checkpoint();
      const run = await runSuite({
        projectDir: outputDir,
        repository: runsRepo,
        projectId,
        ...(params.runTimeoutMs !== undefined ? { timeoutMs: params.runTimeoutMs } : {}),
      });
      return {
        outcome: run.outcome,
        results: run.results.map((result) => ({ testId: result.testId, status: result.status, error: result.error })),
      };
    }

    ctx.report({ build: { phase: "executing", outputDir } });
    let execution = await executeAll();
    const corrections: CorrectionAttempt[] = [];
    let resolved = execution.results.every((result) => result.status === "passed" || result.status === "skipped");

    for (let attempt = 1; attempt <= MAX_CORRECTION_ATTEMPTS && !resolved; attempt++) {
      const failures = classifyRunFailures(execution.results);
      const correctable =
        failures.length > 0 && failures.every((failure) => failure.category === "timing");
      if (!correctable) break; // functional regressions / locator changes are never healed here

      let changed = false;
      for (const failure of failures) {
        const index = currentIrs.findIndex((ir) => ir.id === failure.evidence.testId);
        if (index === -1) continue;
        const proposal = proposeCorrection(currentIrs[index]!, failure, attempt);
        if (proposal === null) continue;
        currentIrs = currentIrs.map((ir, i) => (i === index ? proposal.ir : ir));
        changed = true;
        corrections.push({
          attempt,
          category: failure.category,
          explanation: proposal.explanation,
          changes: proposal.changes,
          resolved: null,
        });
      }
      if (!changed) break;

      // Re-compile (incremental: only corrected tests change) and re-execute.
      const recompilation = await compileAll(currentIrs);
      if (!recompilation.ok) break;
      execution = await executeAll();
      const stillFailing = new Set(
        classifyRunFailures(execution.results).map((failure) => failure.evidence.testId),
      );
      for (const correction of corrections) {
        if (correction.resolved === null) correction.resolved = !stillFailing.size;
      }
      resolved = execution.results.every((result) => result.status === "passed" || result.status === "skipped");
    }

    // -- 6. Persist final IRs + quality evaluation (§13.11) -----------------
    for (const entry of built) {
      const finalIr = currentIrs.find((ir) => ir.id === entry.ir.id) ?? entry.ir;
      const existing = testsRepo.getTest(projectId, entry.ir.id);
      if (existing !== undefined && JSON.stringify(existing.ir) !== JSON.stringify(finalIr)) {
        testsRepo.updateTest(projectId, entry.ir.id, { ir: finalIr });
      }
      entry.ir = finalIr;
    }

    const knownElements = new Set(context.elements.map((element) => element.logicalId));
    const quality = built.map((entry) => evaluateTestQuality(entry.ir, { knownElements }));

    const classifications = classifyRunFailures(execution.results);
    ctx.report({
      build: {
        phase: "finished",
        built: built.length,
        unbuilt,
        executed: true,
        outputDir,
        runOutcome: execution.outcome,
        results: execution.results,
        classifications,
        corrections,
        quality,
      },
    });
    ctx.log.info(
      { built: built.length, unbuilt: unbuilt.length, runOutcome: execution.outcome, corrections: corrections.length },
      "build job finished",
    );
  });
}
