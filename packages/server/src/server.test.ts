import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createJobsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
  type AiCallsRepository,
} from "@sentinelqa/db";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";

/**
 * API tests use Fastify's light injection (real routing/serialization, no
 * socket) plus one real-listen test for the SSE stream. Handlers are real
 * job handlers; state is real SQLite.
 */

const logger: SentinelLogger = createLogger({ name: "server-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  aiCalls: AiCallsRepository;
  deps: ServerDeps;
}

const harnesses: Harness[] = [];

function setup(): Harness {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({
    jobs: createJobsRepository(db),
    checkpointPollMs: 5,
    stopTimeoutMs: 200,
    logger,
  });
  jobManager.registerHandler("build", async (ctx) => {
    ctx.useActions();
    ctx.report({ step: 1 });
    await ctx.checkpoint();
  });
  const aiCalls = createAiCallsRepository(db);
  const deps: ServerDeps = {
    config: parsed.config,
    projects: createProjectsRepository(db),
    jobs: createJobsRepository(db),
    aiCalls,
    jobManager,
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, jobManager, aiCalls, deps };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    await harness.jobManager.stop();
    closeDatabase(harness.db);
  }
});

async function waitForJob(app: FastifyInstance, jobId: string, status: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 400; attempt++) {
    const response = await app.inject({ method: "GET", url: `/api/jobs/${jobId}` });
    const record = response.json() as { status: string };
    if (record.status === status) return record as Record<string, unknown>;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Job ${jobId} never reached status ${status}`);
}

describe("health and settings", () => {
  it("reports health", async () => {
    const { app } = setup();
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { status: string }).status).toBe("ok");
  });

  it("serves a sanitized settings view (no secrets)", async () => {
    const { app } = setup();
    const response = await app.inject({ method: "GET", url: "/api/settings" });
    expect(response.statusCode).toBe(200);
    const settings = response.json() as Record<string, unknown>;
    expect(settings["dataDir"]).toBe("./data");
    expect(settings["server"]).toMatchObject({ host: "127.0.0.1" });
    const ai = settings["ai"] as { providers: unknown[]; models: unknown[] };
    expect(ai["providers"]).toEqual([]);
    expect(ai["models"]).toEqual([]);
    // The raw config object (which could carry apiKeyEnv references) is never
    // dumped; only the sanitized view fields exist.
    expect(Object.keys(settings).sort()).toEqual(["ai", "browser", "budgets", "dataDir", "locatorPolicy", "log", "security", "server"]);
  });

  it("404s unknown routes with a structured error", async () => {
    const { app } = setup();
    const response = await app.inject({ method: "GET", url: "/api/nope" });
    expect(response.statusCode).toBe(404);
    expect((response.json() as { error: { code: string } }).error.code).toBe("NOT_FOUND");
  });
});

describe("project routes", () => {
  it("runs the full CRUD lifecycle", async () => {
    const { app } = setup();

    const created = await app.inject({ method: "POST", url: "/api/projects", payload: { name: "ERPNext", description: "benchmark" } });
    expect(created.statusCode).toBe(201);
    const project = created.json() as { id: string; name: string };
    expect(project.id).toMatch(/^prj_/);

    const listed = await app.inject({ method: "GET", url: "/api/projects" });
    expect((listed.json() as { items: unknown[] }).items).toHaveLength(1);

    const updated = await app.inject({ method: "PUT", url: `/api/projects/${project.id}`, payload: { name: "ERPNext v16" } });
    expect((updated.json() as { name: string }).name).toBe("ERPNext v16");

    const removed = await app.inject({ method: "DELETE", url: `/api/projects/${project.id}` });
    expect(removed.statusCode).toBe(204);

    const missing = await app.inject({ method: "GET", url: `/api/projects/${project.id}` });
    expect(missing.statusCode).toBe(404);
  });

  it("rejects invalid payloads with 400", async () => {
    const { app } = setup();
    const response = await app.inject({ method: "POST", url: "/api/projects", payload: {} });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  });
});

describe("job routes", () => {
  it("submits, executes and exposes events and traces", async () => {
    const { app, jobManager } = setup();
    await jobManager.start();

    const submitted = await app.inject({ method: "POST", url: "/api/jobs", payload: { kind: "build", params: { target: "test" } } });
    expect(submitted.statusCode).toBe(201);
    const job = submitted.json() as { id: string; status: string; correlationId: string };
    expect(job.status).toBe("queued");

    const finished = await waitForJob(app, job.id, "finished");
    expect(finished["startedAt"]).toBeTruthy();

    const events = await app.inject({ method: "GET", url: `/api/jobs/${job.id}/events` });
    const items = (events.json() as { items: Array<{ type: string }> }).items;
    expect(items.some((event) => event.type === "status_changed")).toBe(true);
    expect(items.some((event) => event.type === "progress")).toBe(true);

    const trace = await app.inject({ method: "GET", url: `/api/jobs/${job.id}/trace.jsonl` });
    expect(trace.statusCode).toBe(200);
    expect(trace.headers["content-type"]).toContain("application/x-ndjson");
    const lines = trace.body.trim().split("\n").map((line) => JSON.parse(line) as { type: string });
    expect(lines[0]!.type).toBe("job");
    expect(lines.some((line) => line.type === "event")).toBe(true);
  });

  it("rejects invalid kinds and unregistered handlers", async () => {
    const { app, jobManager } = setup();
    await jobManager.start();
    const invalid = await app.inject({ method: "POST", url: "/api/jobs", payload: { kind: "launch-missiles" } });
    expect(invalid.statusCode).toBe(400);
    const unregistered = await app.inject({ method: "POST", url: "/api/jobs", payload: { kind: "explore" } });
    expect(unregistered.statusCode).toBe(400);
  });

  it("lists jobs with filters", async () => {
    const { app, jobManager } = setup();
    await jobManager.start();
    const submitted = await app.inject({ method: "POST", url: "/api/jobs", payload: { kind: "build" } });
    const job = submitted.json() as { id: string };
    await waitForJob(app, job.id, "finished");

    const filtered = await app.inject({ method: "GET", url: "/api/jobs?status=finished&kind=build" });
    expect((filtered.json() as { items: unknown[] }).items).toHaveLength(1);
    const badFilter = await app.inject({ method: "GET", url: "/api/jobs?status=exploded" });
    expect(badFilter.statusCode).toBe(400);
  });

  it("pauses, resumes and cancels through the API with proper conflicts", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const parsed = parseConfig({});
    if (!parsed.success) throw new Error("config failed");
    const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
    let gateOpen = false;
    jobManager.registerHandler("build", async (ctx) => {
      for (let step = 0; step < 200; step++) {
        await ctx.checkpoint();
        if (!gateOpen) await new Promise((resolve) => setTimeout(resolve, 10));
      }
    });
    const deps: ServerDeps = {
      config: parsed.config,
      projects: createProjectsRepository(db),
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager,
      logger,
    };
    const app = createApp(deps);
    harnesses.push({ app, db, jobManager, aiCalls: createAiCallsRepository(db), deps });
    await jobManager.start();

    const submitted = await app.inject({ method: "POST", url: "/api/jobs", payload: { kind: "build" } });
    const job = submitted.json() as { id: string };
    await waitForJob(app, job.id, "running");

    const paused = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/pause` });
    expect((paused.json() as { status: string }).status).toBe("paused");
    const doublePause = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/pause` });
    expect(doublePause.statusCode).toBe(409);
    expect((doublePause.json() as { error: { code: string } }).error.code).toBe("JOB_STATE_INVALID");

    gateOpen = true;
    const resumed = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/resume` });
    expect((resumed.json() as { status: string }).status).toBe("running");
    await waitForJob(app, job.id, "finished");

    // Cancel on a terminal job is idempotent.
    const cancelled = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/cancel` });
    expect((cancelled.json() as { status: string }).status).toBe("finished");

    const missing = await app.inject({ method: "POST", url: "/api/jobs/job_ghost/pause" });
    expect(missing.statusCode).toBe(404);
  });

  it("cancels a running job to a terminal cancelled state", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    const parsed = parseConfig({});
    if (!parsed.success) throw new Error("config failed");
    const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
    jobManager.registerHandler("build", async (ctx) => {
      for (;;) {
        await ctx.checkpoint();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    });
    const deps: ServerDeps = {
      config: parsed.config,
      projects: createProjectsRepository(db),
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager,
      logger,
    };
    const app = createApp(deps);
    harnesses.push({ app, db, jobManager, aiCalls: createAiCallsRepository(db), deps });
    await jobManager.start();

    const submitted = await app.inject({ method: "POST", url: "/api/jobs", payload: { kind: "build" } });
    const job = submitted.json() as { id: string };
    await waitForJob(app, job.id, "running");
    const cancelled = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/cancel` });
    expect((cancelled.json() as { status: string }).status).toBe("cancelling");
    await waitForJob(app, job.id, "cancelled");
  });
});

describe("ai activity routes", () => {
  it("lists and summarizes persisted ai calls", async () => {
    const { app, aiCalls } = setup();
    const base = { providerId: "local", modelId: "m1", mode: "text" as const, startedAt: "2026-12-10T10:00:00.000Z" };
    aiCalls.record({ ...base, task: "design", status: "ok", correlationId: "cor_a", promptTokens: 10, completionTokens: 4, latencyMs: 120 });
    aiCalls.record({ ...base, task: "design", status: "error", correlationId: "cor_b", error: "boom" });

    const listed = await app.inject({ method: "GET", url: "/api/ai-activity?task=design" });
    expect((listed.json() as { items: unknown[] }).items).toHaveLength(2);
    const byStatus = await app.inject({ method: "GET", url: "/api/ai-activity?status=ok" });
    expect((byStatus.json() as { items: unknown[] }).items).toHaveLength(1);
    const badStatus = await app.inject({ method: "GET", url: "/api/ai-activity?status=nope" });
    expect(badStatus.statusCode).toBe(400);

    const summary = await app.inject({ method: "GET", url: "/api/ai-activity/summary" });
    const summaryJson = summary.json() as { totalCalls: number; okCalls: number; promptTokens: number };
    expect(summaryJson.totalCalls).toBe(2);
    expect(summaryJson.okCalls).toBe(1);
    expect(summaryJson.promptTokens).toBe(10);
  });
});

describe("SSE event stream (real listen)", () => {
  it("streams job events to a connected client", async () => {
    const { app, jobManager } = setup();
    await jobManager.start();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no body reader");
    const decoder = new TextDecoder();

    // First frame: connected.
    const first = await readUntil(reader, decoder, "event: connected", 5000);
    expect(first).toContain("connected");

    // Trigger a job and expect its events on the stream.
    const submitted = await fetch(`${baseUrl}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "build" }),
    });
    const job = (await submitted.json()) as { id: string };

    const stream = await readUntil(reader, decoder, "event: job-event", 10_000);
    expect(stream).toContain(job.id);
    expect(stream).toContain("status_changed");

    controller.abort();
    reader.cancel().catch(() => undefined);
  }, 20_000);
});

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  needle: string,
  timeoutMs: number,
): Promise<string> {
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (!buffer.includes(needle)) {
    if (Date.now() > deadline) {
      throw new Error(`SSE timeout waiting for ${JSON.stringify(needle)}; buffer so far: ${buffer.slice(0, 200)}`);
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
  }
  return buffer;
}