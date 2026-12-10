import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createElementsRepository,
  createJobsRepository,
  createProjectsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
  type ProjectsRepository,
  type TestsRepository,
} from "@sentinelqa/db";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";
import { getActiveRecording, registerRecordingHandler } from "./jobs/recording.js";

/**
 * Recording review routes (phase 4): tests/flows listing, review lifecycle,
 * explicit assertions — plus a gated end-to-end recording through the job API.
 *
 * Gated e2e:
 *   SENTINELQA_E2E=1 pnpm vitest run packages/server
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const logger: SentinelLogger = createLogger({ name: "recording-test", level: "silent" });

const MINIMAL_IR = {
  schemaVersion: "1",
  id: "REC-001",
  name: "Recorded login",
  suite: "recorded",
  requirements: [],
  priority: "medium",
  tags: ["recorded"],
  oracleMode: "characterization",
  variables: {},
  data: {},
  setup: [],
  steps: [{ kind: "navigate", target: "/login" }],
  teardown: [],
  metadata: { generatedBy: "recorder", recordingId: "rec_abc" },
};

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  projects: ProjectsRepository;
  tests: TestsRepository;
  projectId: string;
}

const harnesses: Harness[] = [];

function setup(withRepos = true): Harness {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Record App", description: "" });
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager,
    ...(withRepos
      ? {
          tests: createTestsRepository(db),
          elements: createElementsRepository(db, {
            enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
            ambiguityPolicy: "flag",
            forbidFragile: true,
          }),
        }
      : {}),
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, jobManager, projects, tests: createTestsRepository(db), projectId: project.id };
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

describe("test review routes", () => {
  it("degrades to 501 when the tests repository is absent", async () => {
    const h = setup(false);
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/tests` });
    expect(response.statusCode).toBe(501);
  });

  it("lists tests filtered by status", async () => {
    const h = setup();
    h.tests.createTest({ projectId: h.projectId, id: "REC-001", suite: "recorded", name: "a", ir: MINIMAL_IR });
    h.tests.createTest({
      projectId: h.projectId,
      id: "REC-002",
      suite: "recorded",
      name: "b",
      ir: MINIMAL_IR,
      status: "approved",
    });
    const all = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/tests` });
    expect(all.statusCode).toBe(200);
    expect((all.json() as { items: unknown[] }).items).toHaveLength(2);
    const approved = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/tests?status=approved` });
    expect((approved.json() as { items: unknown[] }).items).toHaveLength(1);
  });

  it("returns 404 for unknown tests", async () => {
    const h = setup();
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/tests/NOPE` });
    expect(response.statusCode).toBe(404);
  });

  it("moves a test through the review lifecycle", async () => {
    const h = setup();
    h.tests.createTest({ projectId: h.projectId, id: "REC-001", suite: "recorded", name: "a", ir: MINIMAL_IR });
    const response = await h.app.inject({
      method: "PATCH",
      url: `/api/projects/${h.projectId}/tests/REC-001`,
      payload: { status: "approved" },
    });
    expect(response.statusCode).toBe(200);
    expect((response.json() as { status: string }).status).toBe("approved");
  });

  it("adds an explicit assertion with approved provenance", async () => {
    const h = setup();
    h.tests.createTest({ projectId: h.projectId, id: "REC-001", suite: "recorded", name: "a", ir: MINIMAL_IR });
    const response = await h.app.inject({
      method: "POST",
      url: `/api/projects/${h.projectId}/tests/REC-001/assertions`,
      payload: { target: { url: true }, check: "contains", expected: "/dashboard", description: "lands on dashboard" },
    });
    expect(response.statusCode).toBe(200);
    const updated = response.json() as { ir: { steps: Array<Record<string, unknown>> } };
    const assertion = updated.ir.steps.at(-1)!;
    expect(assertion["kind"]).toBe("assert");
    expect(assertion["provenance"]).toMatchObject({ source: "approved" });

    // Invalid assertions are rejected with 400.
    const bad = await h.app.inject({
      method: "POST",
      url: `/api/projects/${h.projectId}/tests/REC-001/assertions`,
      payload: { target: { url: true }, check: "visible" }, // visible requires element target
    });
    expect(bad.statusCode).toBe(400);
  });

  it("serves flows and elements listings", async () => {
    const h = setup();
    h.tests.createFlow({
      projectId: h.projectId,
      id: "flow-abc",
      name: "Add item",
      ir: { id: "flow-abc", name: "Add item", params: [], steps: [{ kind: "navigate", target: "/x" }] },
    });
    const flows = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/flows` });
    expect(flows.statusCode).toBe(200);
    expect((flows.json() as { items: unknown[] }).items).toHaveLength(1);
    const elements = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/elements` });
    expect(elements.statusCode).toBe(200);
    expect((elements.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("previews the generated Playwright source for a test (phase 6)", async () => {
    const h = setup();
    h.tests.createTest({ projectId: h.projectId, id: "REC-001", suite: "recorded", name: "Recorded login", ir: MINIMAL_IR });
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/tests/REC-001/code` });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { source: string; elementRefs: string[] };
    expect(body.source).toContain("@playwright/test");
    expect(body.source).toContain("Recorded login");
    expect(body.source).toContain("ctx.page.goto");
  });

  it("refuses to preview code when an element cannot be resolved (phase 6)", async () => {
    const h = setup();
    h.tests.createTest({
      projectId: h.projectId,
      id: "REC-002",
      suite: "recorded",
      name: "b",
      ir: { ...MINIMAL_IR, id: "REC-002", steps: [{ kind: "click", element: "ghost.button" }] },
    });
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/tests/REC-002/code` });
    expect(response.statusCode).toBe(400);
    expect((response.json() as { error: { message: string } }).error.message).toContain("unresolved elements");
  });
});

// ---------------------------------------------------------------------------
// Gated e2e: recording through the job API against a fixture app
// ---------------------------------------------------------------------------

const LOGIN_FIXTURE = `<!doctype html>
<html>
  <head><title>Login</title></head>
  <body>
    <h1>Sign in</h1>
    <form action="/welcome" method="get" data-testid="login.form">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" data-testid="login.email" required />
      <label for="pass">Password</label>
      <input id="pass" name="pass" type="password" data-testid="login.pass" required />
      <button type="submit" data-testid="login.submit">Sign in</button>
    </form>
  </body>
</html>`;

const WELCOME_FIXTURE = `<!doctype html>
<html>
  <head><title>Welcome</title></head>
  <body><h1>Welcome</h1><p data-testid="welcome.text">Hello</p></body>
</html>`;

describeMaybe("recording job handler (e2e)", () => {
  let server: Server;
  let baseUrl = "";
  let db: ReturnType<typeof openDatabase>;
  let jobManager: JobManager;
  let app: FastifyInstance;
  let projectId = "";
  let tests: TestsRepository;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/welcome") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(WELCOME_FIXTURE);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(LOGIN_FIXTURE);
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
    registerRecordingHandler(jobManager, {
      db,
      policy: { enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"], ambiguityPolicy: "flag", forbidFragile: true },
    });
    const projects = createProjectsRepository(db);
    projectId = projects.create({ name: "Fixture", description: "" }).id;
    tests = createTestsRepository(db);
    const deps: ServerDeps = {
      config: parsed.config,
      projects,
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager,
      tests,
      elements: createElementsRepository(db, {
        enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
        ambiguityPolicy: "flag",
        forbidFragile: true,
      }),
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

  async function waitForActiveRecording(jobId: string): Promise<void> {
    for (let attempt = 0; attempt < 400; attempt++) {
      if (getActiveRecording(jobId) !== undefined) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`recording for job ${jobId} never became active`);
  }

  async function interact(jobId: string, payload: Record<string, unknown>): Promise<void> {
    const response = await app.inject({ method: "POST", url: `/api/jobs/${jobId}/recording/interactions`, payload });
    if (response.statusCode !== 200) {
      throw new Error(`interaction failed (${response.statusCode}): ${response.body}`);
    }
  }

  it("records a login flow through the API and persists the test with elements", async () => {
    const submit = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: {
        kind: "record",
        projectId,
        params: { startUrl: `${baseUrl}/login`, testName: "Recorded login", testId: "REC-E2E-1", suite: "recorded" },
      },
    });
    expect(submit.statusCode).toBe(201);
    const job = submit.json() as { id: string };

    await waitForActiveRecording(job.id);

    // The QA drives the recorded page through the bounded channel.
    await interact(job.id, { kind: "fill", testId: "login.email", value: "qa@sentinel.dev" });
    await interact(job.id, { kind: "fill", testId: "login.pass", value: "s3cret" });
    await interact(job.id, { kind: "click", testId: "login.submit" });

    // Stop the recording; the job finalizes (convert + persist).
    const stop = await app.inject({ method: "POST", url: `/api/jobs/${job.id}/recording/stop` });
    expect(stop.statusCode).toBe(200);

    // Await job completion.
    let status = "";
    for (let attempt = 0; attempt < 400; attempt++) {
      const record = (await app.inject({ method: "GET", url: `/api/jobs/${job.id}` })).json() as { status: string };
      status = record.status;
      if (["finished", "failed", "cancelled"].includes(status)) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(status).toBe("finished");

    // The test was persisted as draft with recorder metadata.
    const testResponse = await app.inject({ method: "GET", url: `/api/projects/${projectId}/tests/REC-E2E-1` });
    expect(testResponse.statusCode).toBe(200);
    const testRecord = testResponse.json() as { status: string; ir: { metadata: { generatedBy: string }; steps: Array<{ kind: string }> } };
    expect(testRecord.status).toBe("draft");
    expect(testRecord.ir.metadata.generatedBy).toBe("recorder");
    expect(testRecord.ir.steps.some((step) => step.kind === "fill")).toBe(true);

    // Elements were registered with strict candidates (evidence).
    const elementsResponse = await app.inject({ method: "GET", url: `/api/projects/${projectId}/elements` });
    expect(elementsResponse.statusCode).toBe(200);
    const elements = (elementsResponse.json() as { items: Array<{ logicalId: string; candidates: Array<{ candidate: { strategy: string } }> }> }).items;
    const emailElement = elements.find((element) => element.logicalId === "login.email");
    expect(emailElement).toBeDefined();
    expect(emailElement!.candidates.some((located) => located.candidate.strategy === "testid")).toBe(true);

    // Review: add an explicit assertion and approve the test.
    const assertion = await app.inject({
      method: "POST",
      url: `/api/projects/${projectId}/tests/REC-E2E-1/assertions`,
      payload: { target: { url: true }, check: "contains", expected: "/welcome" },
    });
    expect(assertion.statusCode).toBe(200);
    const approved = await app.inject({
      method: "PATCH",
      url: `/api/projects/${projectId}/tests/REC-E2E-1`,
      payload: { status: "approved" },
    });
    expect((approved.json() as { status: string }).status).toBe("approved");

    // Recording events were streamed into the job trace.
    const events = await app.inject({ method: "GET", url: `/api/jobs/${job.id}/events` });
    expect((events.json() as { items: Array<{ payload: unknown }> }).items.some((event) =>
      JSON.stringify(event.payload).includes("recording"),
    )).toBe(true);
  });

  it("rejects interactions that leave the start origin and invalid testids", async () => {
    const submit = await app.inject({
      method: "POST",
      url: "/api/jobs",
      payload: {
        kind: "record",
        projectId,
        params: { startUrl: `${baseUrl}/login`, testName: "Security check", testId: "REC-E2E-2" },
      },
    });
    const job = submit.json() as { id: string };
    await waitForActiveRecording(job.id);

    const crossOrigin = await app.inject({
      method: "POST",
      url: `/api/jobs/${job.id}/recording/interactions`,
      payload: { kind: "goto", url: "http://evil.example.com/" },
    });
    expect(crossOrigin.statusCode).toBe(400);

    const badTestId = await app.inject({
      method: "POST",
      url: `/api/jobs/${job.id}/recording/interactions`,
      payload: { kind: "click", testId: '"]}); alert(1); //' },
    });
    expect(badTestId.statusCode).toBe(400);

    await app.inject({ method: "POST", url: `/api/jobs/${job.id}/recording/stop` });
  });
});
