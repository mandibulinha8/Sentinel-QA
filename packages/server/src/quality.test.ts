import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createDesignRepository,
  createElementsRepository,
  createJobsRepository,
  createProjectsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
  type DesignRepository,
  type ElementsRepository,
  type ProjectsRepository,
  type TestsRepository,
} from "@sentinelqa/db";
import type { RunSuiteOptions, RunSuiteResult } from "@sentinelqa/runner";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";
import { registerQualityHandler } from "./jobs/quality.js";

/**
 * Test Quality Engine server integration (phase 8): the "quality" job handler
 * produces an executed quality report per suite. Execution is injected so the
 * analysis pipeline is exercised without a real Playwright project (the full
 * execution path is covered by the acceptance script).
 */

const logger: SentinelLogger = createLogger({ name: "quality-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  projects: ProjectsRepository;
  design: DesignRepository;
  elements: ElementsRepository;
  tests: TestsRepository;
  projectId: string;
  projectDir: string;
}

const harnesses: Harness[] = [];

const POLICY = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"] as const,
  ambiguityPolicy: "flag" as const,
  forbidFragile: true,
};

/** Builds a compiled-project directory with one spec per test id. */
function makeProjectDir(suite: string, testIds: string[], sourceByTest: Record<string, string> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "sentinelqa-quality-"));
  const suiteDir = join(dir, "tests", suite);
  mkdirSync(suiteDir, { recursive: true });
  for (const testId of testIds) {
    const source = sourceByTest[testId] ?? `import { test } from "@playwright/test";\ntest("${testId}", async () => {});`;
    writeFileSync(join(suiteDir, `${testId}.spec.ts`), source, "utf8");
  }
  return dir;
}

async function setup(runSuiteImpl?: (options: RunSuiteOptions) => Promise<RunSuiteResult>): Promise<Harness> {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
  registerQualityHandler(jobManager, { db, policy: POLICY, ...(runSuiteImpl !== undefined ? { runSuiteImpl } : {}) });
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Quality App", description: "" });
  const design = createDesignRepository(db);
  const elements = createElementsRepository(db, POLICY);
  const tests = createTestsRepository(db);
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager,
    design,
    elements,
    tests,
    logger,
  };
  const harness: Harness = {
    app: createApp(deps),
    db,
    jobManager,
    projects,
    design,
    elements,
    tests,
    projectId: project.id,
    projectDir: makeProjectDir("auth", []),
  };
  harnesses.push(harness);
  await jobManager.start();
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    await harness.jobManager.stop();
    closeDatabase(harness.db);
    rmSync(harness.projectDir, { recursive: true, force: true });
  }
});

/** A minimal valid Test IR document. */
function validIr(id: string, suite = "auth", steps: unknown[] = [{ kind: "navigate", target: "/#/login" }]): Record<string, unknown> {
  return {
    schemaVersion: "1",
    id,
    name: `Test ${id}`,
    suite,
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
  };
}

function seedTest(harness: Harness, id: string, ir: Record<string, unknown>, suite = "auth"): void {
  harness.tests.createTest({
    projectId: harness.projectId,
    id,
    suite,
    name: `Test ${id}`,
    ir,
    status: "approved",
  });
}

async function submitQuality(harness: Harness, params: Record<string, unknown>): Promise<{ id: string }> {
  const submit = await harness.app.inject({
    method: "POST",
    url: "/api/jobs",
    payload: { kind: "quality", projectId: harness.projectId, params },
  });
  expect(submit.statusCode).toBe(201);
  return submit.json() as { id: string };
}

async function awaitJob(harness: Harness, jobId: string): Promise<Record<string, unknown>> {
  let record: Record<string, unknown> = {};
  for (let attempt = 0; attempt < 200; attempt++) {
    record = (await harness.app.inject({ method: "GET", url: `/api/jobs/${jobId}` })).json() as Record<string, unknown>;
    if (["finished", "failed", "cancelled"].includes(record["status"] as string)) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return record;
}

/** Extracts the last quality progress payload from the job events. */
async function lastQuality(harness: Harness, jobId: string): Promise<Record<string, unknown> | undefined> {
  const events = (await harness.app.inject({ method: "GET", url: `/api/jobs/${jobId}/events` })).json() as {
    items: Array<{ payload: unknown }>;
  };
  let last: Record<string, unknown> | undefined;
  for (const event of events.items) {
    const progress = (event.payload as { progress?: { quality?: Record<string, unknown> } }).progress;
    if (progress?.quality !== undefined) last = progress.quality;
  }
  return last;
}

function passingRun(testIds: string[]): (options: RunSuiteOptions) => Promise<RunSuiteResult> {
  return async () => ({
    runId: null,
    exitCode: 0,
    signal: null,
    timedOut: false,
    outcome: "finished",
    stats: null,
    results: testIds.map((testId) => ({
      testId,
      specFile: `tests/auth/${testId}.spec.ts`,
      title: testId,
      projectName: null,
      status: "passed",
      durationMs: 10,
      attempts: 1,
      error: null,
      artifacts: [],
    })),
    stdout: "",
    stderr: "",
  });
}

describe("quality job handler", () => {
  it("rejects a missing project directory", async () => {
    const h = await setup();
    seedTest(h, "AUTH-001", validIr("AUTH-001"));
    const job = await submitQuality(h, { projectDir: join(tmpdir(), "does-not-exist-quality") });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("failed");
  });

  it("produces an executed report with static checks and coverage", async () => {
    const h = await setup(passingRun(["AUTH-001", "AUTH-002"]));
    h.projectDir = makeProjectDir("auth", ["AUTH-001", "AUTH-002"]);
    seedTest(h, "AUTH-001", validIr("AUTH-001"));
    seedTest(h, "AUTH-002", validIr("AUTH-002", "auth", [
      { kind: "navigate", target: "/#/login" },
      { kind: "assert", target: { url: true }, check: "contains", expected: "/dashboard", provenance: { source: "documented" } },
    ]));

    const job = await submitQuality(h, { projectDir: h.projectDir, repeats: 2 });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const report = await lastQuality(h, job.id);
    expect(report).toBeDefined();
    const qualityReport = report!.report as {
      testCount: number;
      checks: Array<{ id: string; status: string }>;
      summary: { totalChecks: number; score: number };
      coverage: { observed: { requirementsTotal: number } };
    };
    expect(qualityReport.testCount).toBe(2);
    // Static checks ran (schema + assertions present).
    const ids = qualityReport.checks.map((check) => check.id);
    expect(ids).toContain("schema");
    expect(ids).toContain("assertions-none");
    expect(qualityReport.summary.totalChecks).toBeGreaterThan(0);
    expect(qualityReport.summary.score).toBeGreaterThan(0);
  });

  it("flags a test weakened to only a visible assertion", async () => {
    const h = await setup(passingRun(["AUTH-003"]));
    h.projectDir = makeProjectDir("auth", ["AUTH-003"]);
    seedTest(h, "AUTH-003", validIr("AUTH-003", "auth", [
      { kind: "navigate", target: "/#/login" },
      { kind: "assert", target: { element: "login.submit" }, check: "visible", provenance: { source: "observed" } },
    ]));

    const job = await submitQuality(h, { projectDir: h.projectDir, repeats: 1 });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const report = await lastQuality(h, job.id);
    const qualityReport = report!.report as { checks: Array<{ id: string; status: string; testIds?: string[] }> };
    const weak = qualityReport.checks.find((check) => check.id === "assertions-weak");
    expect(weak).toBeDefined();
    expect(weak!.status).toBe("warn");
    expect(weak!.testIds).toContain("AUTH-003");
  });

  it("detects flakiness across repeated runs", async () => {
    // Alternate pass/fail across runs → AUTH-004 is flaky.
    let call = 0;
    const flakyRunner: (options: RunSuiteOptions) => Promise<RunSuiteResult> = async () => {
      call += 1;
      const status: "passed" | "failed" = call % 2 === 1 ? "passed" : "failed";
      return {
        runId: null,
        exitCode: status === "passed" ? 0 : 1,
        signal: null,
        timedOut: false,
        outcome: status === "passed" ? "finished" : "failed",
        stats: null,
        results: [
          {
            testId: "AUTH-004",
            specFile: "tests/auth/AUTH-004.spec.ts",
            title: "AUTH-004",
            projectName: null,
            status,
            durationMs: 10,
            attempts: 1,
            error: status === "failed" ? "boom" : null,
            artifacts: [],
          },
        ],
        stdout: "",
        stderr: "",
      };
    };
    const h = await setup(flakyRunner);
    h.projectDir = makeProjectDir("auth", ["AUTH-004"]);
    seedTest(h, "AUTH-004", validIr("AUTH-004"));

    const job = await submitQuality(h, { projectDir: h.projectDir, repeats: 3 });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const report = await lastQuality(h, job.id);
    const qualityReport = report!.report as { checks: Array<{ id: string; status: string; testIds?: string[] }> };
    const flaky = qualityReport.checks.find((check) => check.id === "flakiness");
    expect(flaky).toBeDefined();
    expect(flaky!.status).toBe("warn");
    expect(flaky!.testIds).toContain("AUTH-004");
  });

  it("flags invalid IR documents through the schema check", async () => {
    const h = await setup(passingRun(["AUTH-005"]));
    h.projectDir = makeProjectDir("auth", ["AUTH-005"]);
    // An IR missing the required `steps` → schema check must flag it.
    seedTest(h, "AUTH-005", { ...validIr("AUTH-005"), steps: undefined });

    const job = await submitQuality(h, { projectDir: h.projectDir, repeats: 1 });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const report = await lastQuality(h, job.id);
    const qualityReport = report!.report as { checks: Array<{ id: string; status: string }> };
    const schema = qualityReport.checks.find((check) => check.id === "schema");
    expect(schema).toBeDefined();
    expect(schema!.status).toBe("fail");
  });

  it("filters by suite", async () => {
    const h = await setup(passingRun(["AUTH-006"]));
    h.projectDir = makeProjectDir("auth", ["AUTH-006"]);
    seedTest(h, "AUTH-006", validIr("AUTH-006", "auth"));
    seedTest(h, "OTHER-001", validIr("OTHER-001", "other"), "other");

    const job = await submitQuality(h, { projectDir: h.projectDir, suite: "auth", repeats: 1 });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const report = await lastQuality(h, job.id);
    const qualityReport = report!.report as { testCount: number; suite: string };
    expect(qualityReport.testCount).toBe(1);
    expect(qualityReport.suite).toBe("auth");
  });
});
