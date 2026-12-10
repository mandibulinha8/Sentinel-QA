import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createCredentialsRepository,
  createJobsRepository,
  createProjectsRepository,
  CryptoBox,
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

/** Credential fixture values (also used to assert secrets never leak). */
const FIXTURE_CREDENTIAL = { name: "admin", username: "admin@app.local", secret: "s3cr3t-pass-DO-NOT-LEAK" };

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
  "/login": `<!doctype html><html><head><title>Login</title></head><body>
    <h1>Login</h1>
    <form id="login-form">
      <label for="email">Email</label><input id="email" name="email" type="email" data-testid="login.email" />
      <label for="pass">Password</label><input id="pass" name="password" type="password" data-testid="login.password" />
      <button type="submit" data-testid="login.submit">Sign in</button>
    </form>
    <p data-testid="login.error" hidden>Invalid credentials</p>
    <script>
      document.getElementById("login-form").addEventListener("submit", (event) => {
        event.preventDefault();
        const email = document.getElementById("email").value;
        const pass = document.getElementById("pass").value;
        if (email === "${FIXTURE_CREDENTIAL.username}" && pass === "${FIXTURE_CREDENTIAL.secret}") {
          window.location.href = "/protected";
        } else {
          document.getElementById("login.error").hidden = false;
        }
      });
    </script>
  </body></html>`,
  "/protected": `<!doctype html><html><head><title>Protected</title></head><body>
    <h1>Protected area</h1>
    <p>Authenticated dashboard content.</p>
    <a href="/login" data-testid="nav.logout">Logout</a>
  </body></html>`,
};

describeMaybe("exploration job handler (e2e)", () => {
  let server: Server;
  let baseUrl = "";
  let db: ReturnType<typeof openDatabase>;
  let jobManager: JobManager;
  let app: FastifyInstance;
  let projectId = "";
  let credentialId = "";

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
    const credentials = createCredentialsRepository(db, new CryptoBox("exploration-test-master-key-123456"));
    jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 2000, logger });
    registerExplorationHandler(jobManager, { db, credentials });
    const projects = createProjectsRepository(db);
    projectId = projects.create({ name: "Fixture", description: "" }).id;
    credentialId = credentials.create({
      projectId,
      name: FIXTURE_CREDENTIAL.name,
      username: FIXTURE_CREDENTIAL.username,
      secret: FIXTURE_CREDENTIAL.secret,
    }).id;
    const deps: ServerDeps = {
      config: parsed.config,
      projects,
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager,
      kb: createKbRepository(db),
      credentials,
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

  it("explores authenticated states when a credential is provided", async () => {
    const record = await submitAndAwait(
      { startUrl: `${baseUrl}/login`, credentialId, maxActions: 4, maxStates: 8, settleMs: 120 },
      "finished",
    );
    expect(record["status"]).toBe("finished");

    // The deterministic login succeeded and exploration continued post-login.
    const progress = record["progress"] as
      | { exploration?: { result?: { login?: { attempted: boolean; succeeded: boolean; reason?: string }; statesVisited: number } } }
      | null
      | undefined;
    const result = progress?.exploration?.result;
    expect(result?.login?.attempted).toBe(true);
    expect(result?.login?.succeeded).toBe(true);

    // The protected page/state reached through the login form is in the KB.
    const kb = createKbRepository(db);
    const pages = kb.listNodes({ kind: "page" });
    expect(pages.some((page) => page.urlPattern === "/protected")).toBe(true);
    const states = kb.listNodes({ kind: "state", includeStale: true });
    expect(states.some((state) => (state.urlPattern ?? "").includes("/protected"))).toBe(true);

    // The secret NEVER leaks: not in the trace, not in the events, not in the
    // KB nodes, and not in the persisted job params (only the credentialId).
    const trace = await app.inject({ method: "GET", url: `/api/jobs/${record["id"] as string}/trace.jsonl` });
    expect(trace.body).not.toContain(FIXTURE_CREDENTIAL.secret);
    const eventsResponse = await app.inject({ method: "GET", url: `/api/jobs/${record["id"] as string}/events` });
    expect(eventsResponse.body).not.toContain(FIXTURE_CREDENTIAL.secret);
    expect(JSON.stringify(kb.listNodes({ limit: 5000, includeStale: true }))).not.toContain(FIXTURE_CREDENTIAL.secret);
    expect(JSON.stringify(record["params"])).not.toContain(FIXTURE_CREDENTIAL.secret);
  });

  it("invalid credentials do not block exploration (login reported, exploration continues)", async () => {
    const wrong = createCredentialsRepository(db, new CryptoBox("exploration-test-master-key-123456")).create({
      projectId,
      name: "wrong-admin",
      username: FIXTURE_CREDENTIAL.username,
      secret: "definitely-wrong",
    });
    const record = await submitAndAwait(
      { startUrl: `${baseUrl}/login`, credentialId: wrong.id, maxActions: 3, maxStates: 6, settleMs: 120 },
      "finished",
    );
    expect(record["status"]).toBe("finished");
    const progress = record["progress"] as
      | { exploration?: { result?: { login?: { attempted: boolean; succeeded: boolean } } } }
      | null
      | undefined;
    expect(progress?.exploration?.result?.login?.attempted).toBe(true);
    expect(progress?.exploration?.result?.login?.succeeded).toBe(false);
  });

  it("fails cleanly when the credential belongs to another project", async () => {
    const projects = createProjectsRepository(db);
    const otherProject = projects.create({ name: "Other", description: "" });
    const credentials = createCredentialsRepository(db, new CryptoBox("exploration-test-master-key-123456"));
    const foreign = credentials.create({
      projectId: otherProject.id,
      name: "foreign",
      username: "x@y.z",
      secret: "foreign-secret",
    });
    const response = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: { kind: "explore", projectId, params: { startUrl: `${baseUrl}/login`, credentialId: foreign.id } },
    });
    expect(response.statusCode).toBe(201);
    const job = response.json() as { id: string };
    for (let attempt = 0; attempt < 200; attempt++) {
      const record = (await app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as {
        status: string;
        error?: string;
      };
      if (record.status === "failed") {
        expect(record.error?.toLowerCase()).toContain("not found");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("cross-project credential job never failed");
  });
});
