import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createJobsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
} from "@sentinelqa/db";
import { createKbRepository } from "@sentinelqa/kb";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";
import { registerExplorationHandler } from "./jobs/exploration.js";

/**
 * Exploration job handler over the real HTTP API with a real browser session
 * against a local fixture app. Gated:
 *   SENTINELQA_E2E=1 pnpm vitest run packages/server
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const logger: SentinelLogger = createLogger({ name: "exploration-test", level: "silent" });

const PAGES: Record<string, string> = {
  "/": `<!doctype html><html><head><title>Home</title></head><body>
    <h1>Home</h1>
    <a href="/about" data-testid="nav.about">About</a>
    <button data-testid="nav.logout">Logout</button>
  </body></html>`,
  "/about": `<!doctype html><html><head><title>About</title></head><body>
    <h1>About</h1>
    <form action="/about" method="post"><label for="n">Name</label><input id="n" name="n" type="text" /><button type="submit">Send</button></form>
    <a href="/" data-testid="nav.home">Home</a>
  </body></html>`,
};

describeMaybe("exploration job handler (e2e)", () => {
  let server: Server;
  let baseUrl = "";
  let db: ReturnType<typeof openDatabase>;
  let jobManager: JobManager;
  let app: FastifyInstance;
  let projectId = "";

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const html = PAGES[url.pathname];
      if (html === undefined) {
        res.writeHead(404, { "content-type": "text/html" });
        res.end("<h1>Not found</h1>");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    baseUrl = `http://127.0.0.1:${address.port}`;

    db = openDatabase(":memory:");
    migrate(db);
    const parsed = parseConfig({ dataDir: "./data" });
    if (!parsed.success) throw new Error("config failed");
    jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 2000, logger });
    registerExplorationHandler(jobManager, { db });
    const projects = createProjectsRepository(db);
    projectId = projects.create({ name: "Fixture", description: "" }).id;
    const deps: ServerDeps = {
      config: parsed.config,
      projects,
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager,
      kb: createKbRepository(db),
      logger,
    };
    app = createApp(deps);
    await jobManager.start();
  });

  afterAll(async () => {
    await app?.close();
    await jobManager?.stop();
    server?.close();
    if (db !== undefined) closeDatabase(db);
  });

  async function submitAndAwait(params: Record<string, unknown>, expectedStatus: string): Promise<Record<string, unknown>> {
    const response = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "explore", projectId, params },
    });
    expect(response.statusCode).toBe(201);
    const job = response.json() as { id: string };
    for (let attempt = 0; attempt < 600; attempt++) {
      const record = (await app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as { status: string };
      if (record.status === expectedStatus) return record as Record<string, unknown>;
      if (["finished", "failed", "cancelled"].includes(record.status) && record.status !== expectedStatus) {
        throw new Error(`job ${job.id} ended as ${record.status}, expected ${expectedStatus}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`job ${job.id} never reached ${expectedStatus}`);
  }

  it("explores a real app through the API and persists the graph", async () => {
    const record = await submitAndAwait(
      { startUrl: `${baseUrl}/`, maxActions: 4, maxStates: 6, settleMs: 40 },
      "finished",
    );
    expect(record["status"]).toBe("finished");

    const kb = createKbRepository(db);
    const pages = kb.listNodes({ kind: "page" });
    expect(pages.some((page) => page.urlPattern === "/")).toBe(true);
    const states = kb.listNodes({ kind: "state", includeStale: true });
    expect(states.length).toBeGreaterThanOrEqual(2);
    const actions = kb.listNodes({ kind: "action" });
    expect(actions.length).toBeGreaterThanOrEqual(1);

    // Exploration events were streamed into the job trace.
    const eventsResponse = await app.inject({ method: "GET", url: `/api/jobs/${record["id"] as string}/events` });
    const events = (eventsResponse.json() as { items: Array<{ payload: unknown }> }).items;
    expect(events.some((event) => JSON.stringify(event.payload).includes("exploration"))).toBe(true);

    // The destructive Logout button was never executed.
    const trace = await app.inject({ method: "GET", url: `/api/jobs/${record["id"] as string}/trace.jsonl` });
    expect(trace.statusCode).toBe(200);
    const executedLogout = trace.body.split("\n").some((line) => {
      if (line.trim() === "") return false;
      const parsed = JSON.parse(line) as { record?: { action?: string } };
      return parsed.record?.action === "Logout";
    });
    expect(executedLogout).toBe(false);
  });

  it("fails cleanly with invalid parameters", async () => {
    const record = await submitAndAwait({ maxActions: 3 }, "failed");
    expect(typeof record["error"]).toBe("string");
    expect((record["error"] as string).toLowerCase()).toContain("starturl");
  });

  it("rejects exploration without a project", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "explore", params: { startUrl: `${baseUrl}/` } },
    });
    expect(response.statusCode).toBe(201);
    const job = response.json() as { id: string };
    for (let attempt = 0; attempt < 200; attempt++) {
      const record = (await app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as { status: string };
      if (record.status === "failed") {
        expect(record).toBeTruthy();
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("job without projectId never failed");
  });
});
