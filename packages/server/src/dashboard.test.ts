import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createDesignRepository,
  createElementsRepository,
  createJobsRepository,
  createMaintenanceRepository,
  createProjectsRepository,
  createTestRunsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
  type ProjectsRepository,
} from "@sentinelqa/db";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./index.js";

/**
 * Dashboard aggregation tests (phase 10): the /api/dashboard endpoint reflects
 * real persisted data (projects, tests, runs, failures, flakiness, proposals,
 * coverage) — never invented numbers.
 */

const logger: SentinelLogger = createLogger({ name: "dashboard-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  projects: ProjectsRepository;
  projectId: string;
}

const harnesses: Harness[] = [];

async function setup(): Promise<Harness> {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Dashboard App" });
  const tests = createTestsRepository(db);
  const elements = createElementsRepository(db, {
    enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
    ambiguityPolicy: "flag",
    forbidFragile: true,
  });
  const design = createDesignRepository(db);
  const maintenance = createMaintenanceRepository(db);
  const testRuns = createTestRunsRepository(db);
  const aiCalls = createAiCallsRepository(db);
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls,
    jobManager: undefined,
    tests,
    elements,
    design,
    maintenance,
    testRuns,
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, projects, projectId: project.id };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    closeDatabase(harness.db);
  }
});

describe("dashboard endpoint", () => {
  it("reflects real persisted data", async () => {
    const h = await setup();
    const db = h.db;
    const tests = createTestsRepository(db);
    const design = createDesignRepository(db);
    const maintenance = createMaintenanceRepository(db);
    const testRuns = createTestRunsRepository(db);

    // A requirement + a test covering it.
    design.upsertRequirement({ projectId: h.projectId, id: "REQ-1", title: "Login", description: "d", source: "story" });
    tests.createTest({
      projectId: h.projectId,
      id: "T-1",
      suite: "auth",
      name: "T-1",
      ir: {
        schemaVersion: "1",
        id: "T-1",
        name: "T-1",
        suite: "auth",
        requirements: ["REQ-1"],
        priority: "high",
        tags: [],
        oracleMode: "requirement",
        variables: {},
        data: {},
        setup: [],
        steps: [{ kind: "navigate", target: "/login" }],
        teardown: [],
        metadata: { generatedBy: "manual" },
      },
      status: "approved",
    });

    // A run with passed + failed + flaky results (flakiness signal).
    const run = testRuns.startRun({ projectId: h.projectId });
    testRuns.addResult({ runId: run.id, testId: "T-1", title: "T-1", status: "passed", durationMs: 100 });
    testRuns.addResult({ runId: run.id, testId: "T-2", title: "T-2", status: "failed", durationMs: 200 });
    testRuns.addResult({ runId: run.id, testId: "T-3", title: "T-3", status: "flaky", durationMs: 50 });
    testRuns.finishRun(run.id, { status: "finished" });

    // A pending maintenance proposal.
    maintenance.createProposal({
      id: "prop_1",
      projectId: h.projectId,
      testId: "T-2",
      category: "locator_changed",
      kind: "element_candidates",
      elementLogicalId: "login.submit",
      confidence: 0.8,
      diagnosis: {},
      original: {},
      candidate: {},
      changes: [],
      affectedTests: ["T-2"],
    });

    const res = await h.app.inject({ method: "GET", url: "/api/dashboard" });
    expect(res.statusCode).toBe(200);
    const view = res.json() as {
      projects: { total: number };
      tests: { total: number };
      runs: { total: number; totals: { passed: number; failed: number; flaky: number }; recent: Array<{ passed: number; failed: number; durationMs: number }> };
      flaky: Array<{ testId: string }>;
      maintenance: { proposed: number };
      coverage: { requirementsTotal: number; requirementsCovered: number };
    };
    expect(view.projects.total).toBe(1);
    expect(view.tests.total).toBe(1);
    expect(view.runs.total).toBe(1);
    expect(view.runs.totals.passed).toBe(1);
    expect(view.runs.totals.failed).toBe(1);
    expect(view.runs.totals.flaky).toBe(1);
    expect(view.runs.recent[0]!.durationMs).toBe(350); // 100 + 200 + 50
    expect(view.maintenance.proposed).toBe(1);
    expect(view.coverage.requirementsTotal).toBe(1);
    expect(view.coverage.requirementsCovered).toBe(1);
  });

  it("degrades to zeroes when optional repositories are absent", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const parsed = parseConfig({ dataDir: "./data" });
    if (!parsed.success) throw new Error("config failed");
    const projects = createProjectsRepository(db);
    projects.create({ name: "Bare" });
    const deps: ServerDeps = {
      config: parsed.config,
      projects,
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager: undefined,
      logger,
    };
    const app = createApp(deps);
    harnesses.push({ app, db, projects, projectId: "" });
    const res = await app.inject({ method: "GET", url: "/api/dashboard" });
    expect(res.statusCode).toBe(200);
    const view = res.json() as { tests: { total: number }; runs: { total: number }; maintenance: { proposed: number } };
    expect(view.tests.total).toBe(0);
    expect(view.runs.total).toBe(0);
    expect(view.maintenance.proposed).toBe(0);
  });

  it("scopes to a project when projectId is given", async () => {
    const h = await setup();
    const other = h.projects.create({ name: "Other" });
    const tests = createTestsRepository(h.db);
    tests.createTest({
      projectId: other.id,
      id: "T-OTHER",
      suite: "other",
      name: "T-OTHER",
      ir: {
        schemaVersion: "1",
        id: "T-OTHER",
        name: "T-OTHER",
        suite: "other",
        requirements: [],
        priority: "medium",
        tags: [],
        oracleMode: "requirement",
        variables: {},
        data: {},
        setup: [],
        steps: [{ kind: "navigate", target: "/x" }],
        teardown: [],
        metadata: { generatedBy: "manual" },
      },
      status: "draft",
    });
    const res = await h.app.inject({ method: "GET", url: `/api/dashboard?projectId=${encodeURIComponent(h.projectId)}` });
    const view = res.json() as { projects: { total: number }; tests: { total: number } };
    expect(view.projects.total).toBe(1); // only the scoped project
    expect(view.tests.total).toBe(0); // the other project's test is excluded
  });
});
