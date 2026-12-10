import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import type { AiChatResult, AiService } from "@sentinelqa/ai";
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
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";
import { registerBuildHandler } from "./jobs/build.js";

/**
 * AI Test Builder server integration (phase 6): the "build" job handler turns
 * approved cases into Test IR and persists them as draft tests. Execution
 * (compile + Playwright) is covered by the acceptance script; here we exercise
 * the build-only path (execute=false) plus classification/persistence.
 */

const logger: SentinelLogger = createLogger({ name: "build-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  projects: ProjectsRepository;
  design: DesignRepository;
  elements: ElementsRepository;
  tests: TestsRepository;
  projectId: string;
}

const harnesses: Harness[] = [];

const POLICY = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"] as const,
  ambiguityPolicy: "flag" as const,
  forbidFragile: true,
};

async function setup(aiService?: AiService): Promise<Harness> {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
  registerBuildHandler(jobManager, { db, policy: POLICY, ...(aiService !== undefined ? { aiService } : {}) });
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Build App", description: "" });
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
  const harness: Harness = { app: createApp(deps), db, jobManager, projects, design, elements, tests, projectId: project.id };
  harnesses.push(harness);
  await jobManager.start();
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    await harness.jobManager.stop();
    closeDatabase(harness.db);
  }
});

/** An approved EP case that the deterministic interpreter can build. */
function approvedEpCase(id = "TC-001"): Record<string, unknown> {
  return {
    id,
    title: "Email: Not an email",
    description: "Verify the Email field with an invalid value.",
    objective: "Invalid emails are rejected.",
    priority: "high",
    risk: "high",
    testType: "negative",
    technique: "equivalence_partitioning",
    requirementIds: ["REQ-LOGIN"],
    preconditions: [],
    testData: [{ "login.email": "banana" }],
    steps: [{ order: 1, action: 'Enter banana in "Email" and submit the form.' }],
    expectedResults: [
      { description: "Rejected with a validation error.", provenance: { source: "documented", ref: "REQ-LOGIN" } },
    ],
    evidence: [],
    confidence: 0.8,
    dependencies: [],
    approvalStatus: "approved",
    oracleMode: "requirement",
  };
}

function seedElements(harness: Harness): void {
  harness.elements.create({
    projectId: harness.projectId,
    logicalId: "login.email",
    description: "Email",
    role: "textbox",
    accessibleName: "Email",
    candidates: [{ candidate: { strategy: "testid", value: "login.email" }, meta: { rank: 0, source: "recorder" } }],
  });
  harness.elements.create({
    projectId: harness.projectId,
    logicalId: "login.submit",
    description: "Sign in",
    role: "button",
    accessibleName: "Sign in",
    candidates: [{ candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0, source: "recorder" } }],
  });
  harness.elements.create({
    projectId: harness.projectId,
    logicalId: "login.errorMessage",
    description: "Login error",
    role: "alert",
    accessibleName: null,
    candidates: [{ candidate: { strategy: "testid", value: "login.errorMessage" }, meta: { rank: 0, source: "recorder" } }],
  });
}

async function submitBuild(harness: Harness, params: Record<string, unknown>): Promise<{ id: string }> {
  const submit = await harness.app.inject({
    method: "POST",
    url: "/api/jobs",
    payload: { kind: "build", projectId: harness.projectId, params },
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

describe("build job handler", () => {
  it("builds approved cases into draft tests (deterministic interpretation)", async () => {
    const h = await setup();
    seedElements(h);
    h.design.upsertTestCase({ projectId: h.projectId, id: "TC-001", title: "Email: Not an email", testCase: approvedEpCase() });
    h.design.setTestCaseStatus(h.projectId, "TC-001", "approved");

    const job = await submitBuild(h, { startUrl: "http://127.0.0.1:9999/", execute: false });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    // A draft test was persisted with valid IR.
    const built = h.tests.listTests(h.projectId);
    expect(built).toHaveLength(1);
    expect(built[0]!.status).toBe("draft");
    const ir = built[0]!.ir as { steps: Array<{ kind: string }>; testCaseId?: string };
    expect(ir.testCaseId).toBe("TC-001");
    expect(ir.steps.map((s) => s.kind)).toContain("navigate");
    expect(ir.steps.map((s) => s.kind)).toContain("assert");
  });

  it("ignores cases that are not approved", async () => {
    const h = await setup();
    seedElements(h);
    h.design.upsertTestCase({ projectId: h.projectId, id: "TC-001", title: "pending", testCase: approvedEpCase() });
    // left as pending (not approved)

    const job = await submitBuild(h, { startUrl: "http://127.0.0.1:9999/", execute: false });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("failed"); // no approved cases → validation error
    expect(h.tests.listTests(h.projectId)).toHaveLength(0);
  });

  it("reports unbuilt cases when interpretation is impossible", async () => {
    const h = await setup();
    seedElements(h);
    // A case whose steps match no deterministic template and no AI is provided.
    h.design.upsertTestCase({
      projectId: h.projectId,
      id: "TC-002",
      title: "Mystery",
      testCase: { ...approvedEpCase("TC-002"), steps: [{ order: 1, action: "Do something magical." }] },
    });
    h.design.setTestCaseStatus(h.projectId, "TC-002", "approved");

    const job = await submitBuild(h, { startUrl: "http://127.0.0.1:9999/", execute: false });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("failed"); // nothing buildable
    expect(h.tests.listTests(h.projectId)).toHaveLength(0);
  });

  it("uses AI interpretation when a provider is available", async () => {
    const chat = (async () => ({
      content: "{}",
      data: {
        steps: [
          { kind: "navigate", target: "/#/login" },
          { kind: "fill", element: "login.email", value: "banana" },
          { kind: "click", element: "login.submit" },
        ],
        assertions: [{ expectedIndex: 0, target: { element: "login.errorMessage" }, check: "visible" }],
        justification: "Login form; error element validates rejection.",
      },
      toolCalls: [],
      finishReason: "stop",
      usage: { promptTokens: 10, completionTokens: 20 },
      strategy: "prompt_extraction",
      attempts: 1,
    })) as unknown as AiService["chat"];
    const aiService = { chat, resolveModel: (() => { throw new Error("n/a"); }) as AiService["resolveModel"], providers: new Map(), listModels: () => [] } satisfies AiService;

    const h = await setup(aiService);
    seedElements(h);
    h.design.upsertTestCase({ projectId: h.projectId, id: "TC-001", title: "Email: Not an email", testCase: approvedEpCase() });
    h.design.setTestCaseStatus(h.projectId, "TC-001", "approved");

    const job = await submitBuild(h, { startUrl: "http://127.0.0.1:9999/", execute: false });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const built = h.tests.listTests(h.projectId);
    expect(built).toHaveLength(1);
    const ir = built[0]!.ir as { steps: Array<{ kind: string }> };
    // AI interpretation provided the navigate step (deterministic would not).
    expect(ir.steps[0]!.kind).toBe("navigate");
  });
});
