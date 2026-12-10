import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createElementsRepository,
  createJobsRepository,
  createMaintenanceRepository,
  createProjectsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
  type ElementsRepository,
  type MaintenanceRepository,
  type ProjectsRepository,
  type TestsRepository,
} from "@sentinelqa/db";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, registerMaintenanceHandler, type ServerDeps } from "./index.js";

/**
 * Intelligent Maintenance server integration (phase 9): the "maintenance" job
 * diagnoses failures and creates reviewable repair proposals; the routes
 * drive the approve/reject/apply/revert lifecycle (apply mutates the Element
 * Registry candidates, revert restores them).
 */

const logger: SentinelLogger = createLogger({ name: "maintenance-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  projects: ProjectsRepository;
  elements: ElementsRepository;
  tests: TestsRepository;
  maintenance: MaintenanceRepository;
  projectId: string;
}

const harnesses: Harness[] = [];

const POLICY = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"] as const,
  ambiguityPolicy: "flag" as const,
  forbidFragile: true,
};

function validIr(id: string): Record<string, unknown> {
  return {
    schemaVersion: "1",
    id,
    name: `Test ${id}`,
    suite: "auth",
    requirements: [],
    priority: "high",
    tags: [],
    oracleMode: "requirement",
    variables: {},
    data: {},
    setup: [],
    steps: [
      { kind: "navigate", target: "/#/login" },
      { kind: "click", element: "login.submit" },
    ],
    teardown: [],
    metadata: { generatedBy: "manual" },
  };
}

async function setup(): Promise<Harness> {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
  registerMaintenanceHandler(jobManager, { db, policy: POLICY });
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Maintenance App" });
  const elements = createElementsRepository(db, POLICY);
  const tests = createTestsRepository(db);
  const maintenance = createMaintenanceRepository(db);
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager,
    elements,
    tests,
    maintenance,
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, jobManager, projects, elements, tests, maintenance, projectId: project.id };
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

function seedElement(harness: Harness, logicalId: string, testidValue: string): void {
  harness.elements.create({
    projectId: harness.projectId,
    logicalId,
    description: logicalId,
    role: "button",
    accessibleName: logicalId,
    candidates: [{ candidate: { strategy: "testid", value: testidValue }, meta: { rank: 0, source: "recorder" } }],
  });
}

async function submitJob(harness: Harness, params: Record<string, unknown>): Promise<{ id: string }> {
  const submit = await harness.app.inject({
    method: "POST",
    url: "/api/jobs",
    payload: { kind: "maintenance", projectId: harness.projectId, params },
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

async function lastMaintenance(harness: Harness, jobId: string): Promise<Record<string, unknown> | undefined> {
  const events = (await harness.app.inject({ method: "GET", url: `/api/jobs/${jobId}/events` })).json() as {
    items: Array<{ payload: unknown }>;
  };
  let last: Record<string, unknown> | undefined;
  for (const event of events.items) {
    const progress = (event.payload as { progress?: { maintenance?: Record<string, unknown> } }).progress;
    if (progress?.maintenance !== undefined) last = progress.maintenance;
  }
  return last;
}

describe("maintenance job", () => {
  it("diagnoses a locator change and creates a repair proposal", async () => {
    const h = await setup();
    seedElement(h, "login.submit", "login.submit");
    h.tests.createTest({ projectId: h.projectId, id: "AUTH-001", suite: "auth", name: "t", ir: validIr("AUTH-001"), status: "approved" });

    const job = await submitJob(h, {
      failures: [{ testId: "AUTH-001", error: "locator resolved to 0 elements", elementLogicalId: "login.submit" }],
      discoveredCandidates: {
        "login.submit": [{ candidate: { strategy: "testid", value: "login.signIn" }, meta: { rank: 0, source: "ai" } }],
      },
    });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const payload = await lastMaintenance(h, job.id);
    const diagnoses = payload?.["diagnoses"] as Array<{ category: string; repairable: boolean; proposalId: string | null }> | undefined;
    expect(diagnoses).toHaveLength(1);
    expect(diagnoses![0]!.category).toBe("locator_changed");
    expect(diagnoses![0]!.repairable).toBe(true);
    expect(diagnoses![0]!.proposalId).not.toBeNull();

    // The proposal was persisted.
    const proposals = h.maintenance.listProposals(h.projectId);
    expect(proposals).toHaveLength(1);
    expect(proposals[0]!.kind).toBe("element_candidates");
    expect(proposals[0]!.status).toBe("proposed");
  });

  it("does NOT create a proposal for a functional regression", async () => {
    const h = await setup();
    seedElement(h, "login.submit", "login.submit");
    h.tests.createTest({ projectId: h.projectId, id: "AUTH-002", suite: "auth", name: "t", ir: validIr("AUTH-002"), status: "approved" });

    const job = await submitJob(h, {
      failures: [{ testId: "AUTH-002", error: "expect(locator).toContainText assertion failed" }],
    });
    const record = await awaitJob(h, job.id);
    expect(record["status"]).toBe("finished");

    const payload = await lastMaintenance(h, job.id);
    const diagnoses = payload?.["diagnoses"] as Array<{ category: string; proposalId: string | null }> | undefined;
    expect(diagnoses![0]!.category).toBe("functional_regression");
    expect(diagnoses![0]!.proposalId).toBeNull();
    expect(h.maintenance.listProposals(h.projectId)).toHaveLength(0);
  });

  it("diagnoses a locator change WITHOUT discovered candidates (no proposal)", async () => {
    const h = await setup();
    seedElement(h, "login.submit", "login.submit");
    h.tests.createTest({ projectId: h.projectId, id: "AUTH-003", suite: "auth", name: "t", ir: validIr("AUTH-003"), status: "approved" });

    const job = await submitJob(h, {
      failures: [{ testId: "AUTH-003", error: "locator resolved to 0 elements", elementLogicalId: "login.submit" }],
    });
    await awaitJob(h, job.id);
    const payload = await lastMaintenance(h, job.id);
    const diagnoses = payload?.["diagnoses"] as Array<{ category: string; proposalId: string | null }> | undefined;
    expect(diagnoses![0]!.category).toBe("locator_changed");
    expect(diagnoses![0]!.proposalId).toBeNull(); // nothing discovered → no proposal
  });
});

describe("maintenance lifecycle routes", () => {
  /** Creates a locator proposal via the job and returns its id. */
  async function seedLocatorProposal(h: Harness): Promise<string> {
    seedElement(h, "login.submit", "login.submit");
    h.tests.createTest({ projectId: h.projectId, id: "AUTH-010", suite: "auth", name: "t", ir: validIr("AUTH-010"), status: "approved" });
    const job = await submitJob(h, {
      failures: [{ testId: "AUTH-010", error: "locator resolved to 0 elements", elementLogicalId: "login.submit" }],
      discoveredCandidates: {
        "login.submit": [{ candidate: { strategy: "testid", value: "login.signIn" }, meta: { rank: 0, source: "ai" } }],
      },
    });
    await awaitJob(h, job.id);
    const proposal = h.maintenance.listProposals(h.projectId)[0]!;
    return proposal.id;
  }

  it("lists and fetches proposals", async () => {
    const h = await setup();
    const proposalId = await seedLocatorProposal(h);
    const list = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/maintenance/proposals` });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);
    const detail = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}` });
    expect(detail.statusCode).toBe(200);
    expect((detail.json() as { id: string }).id).toBe(proposalId);
  });

  it("approves then applies a locator proposal (updates element candidates)", async () => {
    const h = await setup();
    const proposalId = await seedLocatorProposal(h);

    const approve = await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/approve` });
    expect(approve.statusCode).toBe(200);
    expect((approve.json() as { status: string }).status).toBe("approved");

    const apply = await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/apply` });
    expect(apply.statusCode).toBe(200);
    expect((apply.json() as { status: string }).status).toBe("applied");

    // The element candidates were updated to the discovered locator.
    const element = h.elements.getByLogicalId(h.projectId, "login.submit")!;
    const values = element.candidates.map((located) => located.candidate);
    expect(values.some((candidate) => "value" in candidate && candidate.value === "login.signIn")).toBe(true);
  });

  it("reverts an applied proposal (restores original candidates)", async () => {
    const h = await setup();
    const proposalId = await seedLocatorProposal(h);
    await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/approve` });
    await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/apply` });

    const revert = await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/revert` });
    expect(revert.statusCode).toBe(200);
    expect((revert.json() as { status: string }).status).toBe("reverted");

    // The element candidates were restored to the original.
    const element = h.elements.getByLogicalId(h.projectId, "login.submit")!;
    const values = element.candidates.map((located) => located.candidate);
    expect(values.every((candidate) => !("value" in candidate) || candidate.value === "login.submit")).toBe(true);
  });

  it("enforces the lifecycle (cannot apply a proposed proposal)", async () => {
    const h = await setup();
    const proposalId = await seedLocatorProposal(h);
    // proposed → applied is illegal (must be approved first).
    const apply = await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/apply` });
    expect(apply.statusCode).toBeGreaterThanOrEqual(400);
  });

  it("rejects a proposal", async () => {
    const h = await setup();
    const proposalId = await seedLocatorProposal(h);
    const reject = await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/reject` });
    expect(reject.statusCode).toBe(200);
    expect((reject.json() as { status: string }).status).toBe("rejected");
    // A rejected proposal cannot be approved.
    const approve = await h.app.inject({ method: "POST", url: `/api/projects/${h.projectId}/maintenance/proposals/${proposalId}/approve` });
    expect(approve.statusCode).toBeGreaterThanOrEqual(400);
  });
});
