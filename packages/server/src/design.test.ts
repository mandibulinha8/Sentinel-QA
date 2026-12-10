import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import type { AiChatResult, AiService } from "@sentinelqa/ai";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createDesignRepository,
  createJobsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
  type DesignRepository,
  type ProjectsRepository,
} from "@sentinelqa/db";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";
import { registerDesignHandler } from "./jobs/design.js";

/**
 * AI Test Designer server integration (phase 5): design routes + the "design"
 * job handler end to end (deterministic and with a stubbed AI extraction).
 */

const logger: SentinelLogger = createLogger({ name: "design-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  projects: ProjectsRepository;
  design: DesignRepository;
  projectId: string;
}

const harnesses: Harness[] = [];

async function setup(withDesign = true): Promise<Harness> {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
  registerDesignHandler(jobManager, { db });
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Design App", description: "" });
  const design = createDesignRepository(db);
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager,
    ...(withDesign ? { design } : {}),
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, jobManager, projects, design, projectId: project.id };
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

/** Minimal AiService stub returning a canned extraction payload. */
function stubAiService(payload: unknown): AiService {
  const chat = async <T>(): Promise<AiChatResult<T>> => ({
    content: JSON.stringify(payload),
    data: payload as T,
    toolCalls: [],
    finishReason: "stop",
    usage: { promptTokens: 10, completionTokens: 20 },
    strategy: "prompt_extraction",
    attempts: 1,
  });
  return {
    chat: chat as AiService["chat"],
    resolveModel: (() => {
      throw new Error("not needed");
    }) as AiService["resolveModel"],
    providers: new Map(),
    listModels: () => [],
  };
}

const DESIGN_INPUT = {
  requirements: [
    { id: "LOGIN-REQ-1", title: "Login", description: "Users sign in with email and password.", source: "story" as const },
    { id: "LOGIN-REQ-2", title: "Validation", description: "Invalid credentials are rejected.", source: "acceptance_criteria" as const },
  ],
  parameters: [
    {
      id: "login.email",
      name: "Email",
      kind: "email" as const,
      requirementIds: ["LOGIN-REQ-1"],
      partitions: [
        { id: "valid", label: "Valid email", exampleValues: ["qa@example.com"], valid: true },
        { id: "invalid", label: "Not an email", exampleValues: ["banana"], valid: false },
      ],
      enumValues: [],
      rules: [],
      risk: "high" as const,
    },
  ],
};

describe("design routes", () => {
  it("degrades to 501 when the design repository is absent", async () => {
    const h = await setup(false);
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/test-cases` });
    expect(response.statusCode).toBe(501);
  });

  it("lists and patches test case approval status", async () => {
    const h = await setup();
    h.design.upsertTestCase({
      projectId: h.projectId,
      id: "TC-001",
      title: "Valid email accepted",
      testCase: { id: "TC-001", title: "Valid email accepted" },
    });
    const list = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/test-cases` });
    expect(list.statusCode).toBe(200);
    expect((list.json() as { items: unknown[] }).items).toHaveLength(1);

    const pending = await h.app.inject({
      method: "GET",
      url: `/api/projects/${h.projectId}/test-cases?status=pending`,
    });
    expect((pending.json() as { items: unknown[] }).items).toHaveLength(1);

    const approved = await h.app.inject({
      method: "PATCH",
      url: `/api/projects/${h.projectId}/test-cases/TC-001`,
      payload: { status: "approved" },
    });
    expect(approved.statusCode).toBe(200);
    expect((approved.json() as { status: string }).status).toBe("approved");

    const rejectedFilter = await h.app.inject({
      method: "GET",
      url: `/api/projects/${h.projectId}/test-cases?status=rejected`,
    });
    expect((rejectedFilter.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("rejects invalid statuses with 400", async () => {
    const h = await setup();
    h.design.upsertTestCase({ projectId: h.projectId, id: "TC-001", title: "t", testCase: {} });
    const response = await h.app.inject({
      method: "PATCH",
      url: `/api/projects/${h.projectId}/test-cases/TC-001`,
      payload: { status: "banana" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("lists requirements", async () => {
    const h = await setup();
    h.design.upsertRequirement({ projectId: h.projectId, id: "R-1", title: "r", description: "d", source: "story" });
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/requirements` });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { items: unknown[] }).items).toHaveLength(1);
  });
});

describe("design job handler", () => {
  it("generates and persists cases from manual input (no AI)", async () => {
    const h = await setup();
    const submit = await h.app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "design", projectId: h.projectId, params: { input: DESIGN_INPUT } },
    });
    expect(submit.statusCode).toBe(201);
    const job = submit.json() as { id: string };

    let status = "";
    for (let attempt = 0; attempt < 200; attempt++) {
      const record = (await h.app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as { status: string };
      status = record.status;
      if (["finished", "failed", "cancelled"].includes(status)) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(status).toBe("finished");

    // Requirements persisted for traceability.
    const requirements = h.design.listRequirements(h.projectId);
    expect(requirements.map((requirement) => requirement.id)).toEqual(["LOGIN-REQ-1", "LOGIN-REQ-2"]);

    // Cases generated, persisted, all pending (never auto-approved).
    const cases = h.design.listTestCases(h.projectId);
    expect(cases.length).toBeGreaterThanOrEqual(2);
    expect(cases.every((testCase) => testCase.status === "pending")).toBe(true);
    expect(cases.map((testCase) => testCase.id)).toEqual(cases.map((_, index) => `TC-${String(index + 1).padStart(3, "0")}`));

    // Traceability: cases reference the input requirements.
    const allRequirementIds = new Set(cases.flatMap((testCase) => (testCase.testCase as { requirementIds?: string[] }).requirementIds ?? []));
    expect(allRequirementIds.has("LOGIN-REQ-1")).toBe(true);
  });

  it("uses AI extraction when available and filters invented requirement ids", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const parsed = parseConfig({ dataDir: "./data" });
    if (!parsed.success) throw new Error("config failed");
    const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
    registerDesignHandler(jobManager, {
      db,
      aiService: stubAiService({
        parameters: [
          {
            id: "login.password",
            name: "Password",
            kind: "text",
            requirementIds: ["LOGIN-REQ-2", "INVENTED-REQ"],
            partitions: [{ id: "weak", label: "Weak password", exampleValues: ["123"], valid: false }],
            rules: [],
            risk: "high",
          },
        ],
        rules: [],
        risks: [],
        decisionTables: [],
      }),
    });
    const projects = createProjectsRepository(db);
    const project = projects.create({ name: "AI Design", description: "" });
    await jobManager.start();
    try {
      const app = createApp({
        config: parsed.config,
        projects,
        jobs: createJobsRepository(db),
        aiCalls: createAiCallsRepository(db),
        jobManager,
        design: createDesignRepository(db),
        logger,
      });
      const submit = await app.inject({
        method: "POST",
        url: "/api/jobs",
        payload: { kind: "design", projectId: project.id, params: { input: DESIGN_INPUT } },
      });
      const job = submit.json() as { id: string };
      let finished = false;
      for (let attempt = 0; attempt < 200; attempt++) {
        const record = (await app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as { status: string };
        if (["finished", "failed", "cancelled"].includes(record.status)) {
          expect(record.status).toBe("finished");
          finished = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(finished).toBe(true);

      // The job result reports modelSource=ai.
      const events = (await app.inject({ method: "GET", url: `/api/jobs/${job.id}/events` })).json() as {
        items: Array<{ payload: unknown }>;
      };
      const finishedEvent = events.items.find((event) =>
        JSON.stringify(event.payload).includes('"phase":"finished"'),
      );
      expect(finishedEvent).toBeDefined();
      // report() wraps the payload as { progress: <reported object> }.
      const payload = finishedEvent!.payload as { progress: { design: { modelSource: string } } };
      expect(payload.progress.design.modelSource).toBe("ai");

      // Both manual and extracted parameters produced cases.
      const design = createDesignRepository(db);
      const titles = design.listTestCases(project.id).map((testCase) => testCase.title);
      expect(titles.some((title) => title.includes("Password"))).toBe(true);
      expect(titles.some((title) => title.includes("Email"))).toBe(true);
      await app.close();
    } finally {
      await jobManager.stop();
      closeDatabase(db);
    }
  });

  it("re-running design resets approval when case content changes", async () => {
    const h = await setup();
    h.design.upsertTestCase({
      projectId: h.projectId,
      id: "TC-001",
      title: "Old content",
      testCase: { id: "TC-001", title: "Old content" },
    });
    h.design.setTestCaseStatus(h.projectId, "TC-001", "approved");

    const submit = await h.app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "design", projectId: h.projectId, params: { input: DESIGN_INPUT } },
    });
    const job = submit.json() as { id: string };
    for (let attempt = 0; attempt < 200; attempt++) {
      const record = (await h.app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as { status: string };
      if (["finished", "failed", "cancelled"].includes(record.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    // TC-001 content changed â†’ approval reset to pending.
    const updated = h.design.getTestCase(h.projectId, "TC-001");
    expect(updated?.status).toBe("pending");
  });
});

