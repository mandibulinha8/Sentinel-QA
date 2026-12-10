import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createCredentialsRepository,
  createDesignRepository,
  createElementsRepository,
  createJobsRepository,
  createMaintenanceRepository,
  createProjectsRepository,
  createTestRunsRepository,
  createTestsRepository,
  CryptoBox,
  migrate,
  openDatabase,
} from "@sentinelqa/db";
import { JobManager } from "@sentinelqa/runtime";
import { createKbRepository } from "@sentinelqa/kb";
import { createApp, registerBuildHandler, registerDesignHandler, registerMaintenanceHandler } from "@sentinelqa/server";
import { chromium, type Browser, type Page } from "playwright";

/**
 * Web UI end-to-end tests (real Chromium against the real API serving the
 * real built UI). Gated like the browser engine tests:
 *
 *   pnpm --filter @sentinelqa/web build
 *   SENTINELQA_E2E=1 pnpm vitest run apps/web
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const WEB_ROOT = resolve(__dirname, "..");
const DIST = join(WEB_ROOT, "dist");

interface TestServer {
  listen(options: { port: number; host: string }): Promise<string>;
  close(): Promise<void>;
  server: { address(): unknown };
}

describeMaybe("web UI (e2e)", () => {
  let server: TestServer | undefined;
  let baseUrl = "";
  let manager: JobManager | undefined;
  let db: ReturnType<typeof openDatabase> | undefined;
  let browser: Browser | undefined;
  let page: Page | undefined;
  let projectId = "";

  beforeAll(async () => {
    if (!existsSync(join(DIST, "index.html"))) {
      throw new Error("apps/web/dist missing — run: pnpm --filter @sentinelqa/web build");
    }
    const parsed = parseConfig({});
    if (!parsed.success) throw new Error("config failed");
    db = openDatabase(":memory:");
    migrate(db);
    const jobs = createJobsRepository(db);
    manager = new JobManager({ jobs, checkpointPollMs: 10, stopTimeoutMs: 500 });
    // Design job handler so the Designer page can run real design jobs.
    registerDesignHandler(manager, { db });
    const aiCalls = createAiCallsRepository(db);
    const projects = createProjectsRepository(db);
    const project = projects.create({ name: "Reference App", description: "benchmark target" });
    projectId = project.id;

    // Seed a small knowledge graph so the Knowledge Graph page has real data.
    const kb = createKbRepository(db);
    const appNode = kb.upsertNode({
      kind: "application",
      projectId: project.id,
      name: "Reference App",
      fingerprint: `app:${project.id}`,
      provenance: "documented",
    }).node;
    const pageNode = kb.upsertNode({
      kind: "page",
      projectId: project.id,
      parentId: appNode.id,
      name: "Login",
      urlPattern: "/login",
      fingerprint: "page:/login",
      provenance: "observed",
    }).node;
    const stateNode = kb.upsertNode({
      kind: "state",
      projectId: project.id,
      parentId: pageNode.id,
      name: "Login form",
      urlPattern: "http://localhost:5199/login",
      fingerprint: "state-login-form",
      provenance: "observed",
    }).node;
    const formNode = kb.upsertNode({
      kind: "form",
      projectId: project.id,
      parentId: pageNode.id,
      name: "Credentials",
      fingerprint: "form-credentials",
      provenance: "observed",
      metadata: { fields: [{ tag: "input", type: "email", name: "email", label: "Email", required: true }] },
    }).node;
    kb.connectEdge({ projectId: project.id, fromId: appNode.id, toId: pageNode.id, kind: "contains", provenance: "documented" });
    kb.connectEdge({ projectId: project.id, fromId: pageNode.id, toId: stateNode.id, kind: "contains", provenance: "observed" });
    kb.connectEdge({ projectId: project.id, fromId: stateNode.id, toId: formNode.id, kind: "contains", provenance: "observed" });

    const now = "2026-12-10T12:00:00.000Z";
    aiCalls.record({
      correlationId: "cor_demo",
      task: "design.test-cases",
      role: "reasoning",
      providerId: "local",
      modelId: "demo-model",
      mode: "structured",
      status: "ok",
      attempts: 1,
      promptTokens: 1200,
      completionTokens: 340,
      latencyMs: 850,
      startedAt: now,
      finishedAt: now,
      metadata: { strategy: "json_schema" },
    });
    aiCalls.record({
      correlationId: "cor_demo",
      task: "explore.summarize",
      role: "light",
      providerId: "local",
      modelId: "demo-model",
      mode: "text",
      status: "error",
      attempts: 3,
      promptTokens: 400,
      completionTokens: 0,
      latencyMs: 2100,
      startedAt: now,
      finishedAt: now,
      error: "provider timeout",
    });

    // Seed a recorded test so the Tests review pages have real data (phase 4).
    const tests = createTestsRepository(db);
    const elements = createElementsRepository(db, {
      enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
      ambiguityPolicy: "flag",
      forbidFragile: true,
    });
    tests.createTest({
      projectId: project.id,
      id: "REC-UI-1",
      suite: "recorded",
      name: "Recorded login (UI fixture)",
      ir: {
        schemaVersion: "1",
        id: "REC-UI-1",
        name: "Recorded login (UI fixture)",
        suite: "recorded",
        requirements: [],
        priority: "medium",
        tags: ["recorded"],
        oracleMode: "characterization",
        variables: {},
        data: {},
        setup: [],
        steps: [
          { kind: "navigate", target: "/login" },
          { kind: "fill", element: "login.email", value: "qa@sentinel.dev" },
          { kind: "click", element: "login.submit" },
          {
            kind: "assert",
            target: { url: true },
            check: "contains",
            expected: "/dashboard",
            description: "Final page reached during recording",
            provenance: { source: "observed", note: "Observed at recording rec_uifixture" },
          },
        ],
        teardown: [],
        metadata: { generatedBy: "recorder", recordingId: "rec_uifixture" },
      },
      status: "draft",
      recordingId: "rec_uifixture",
    });
    elements.create({
      projectId: project.id,
      logicalId: "login.submit",
      description: "Sign in",
      role: "button",
      accessibleName: "Sign in",
      candidates: [{ candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0, source: "recorder" } }],
    });
    // Elements needed by the builder interpretation (phase 6).
    elements.create({
      projectId: project.id,
      logicalId: "login.email",
      description: "Email",
      role: "textbox",
      accessibleName: "Email",
      candidates: [{ candidate: { strategy: "testid", value: "login.email" }, meta: { rank: 0, source: "recorder" } }],
    });
    elements.create({
      projectId: project.id,
      logicalId: "login.errorMessage",
      description: "Login error",
      role: "alert",
      accessibleName: null,
      candidates: [{ candidate: { strategy: "testid", value: "login.errorMessage" }, meta: { rank: 0, source: "recorder" } }],
    });

    // Seed requirements + a generated test case so the Designer pages have data (phase 5).
    const design = createDesignRepository(db);
    design.upsertRequirement({
      projectId: project.id,
      id: "LOGIN-REQ-1",
      title: "Login",
      description: "Users sign in with email and password.",
      source: "story",
    });
    design.upsertRequirement({
      projectId: project.id,
      id: "LOGIN-REQ-2",
      title: "Validation",
      description: "Invalid credentials are rejected.",
      source: "acceptance_criteria",
    });
    design.upsertTestCase({
      projectId: project.id,
      id: "TC-UI-1",
      title: "Valid credentials are accepted",
      testCase: {
        id: "TC-UI-1",
        title: "Valid credentials are accepted",
        objective: "Verify that valid credentials reach the dashboard",
        priority: "high",
        risk: "medium",
        testType: "functional",
        technique: "equivalence_partitioning",
        requirementIds: ["LOGIN-REQ-1"],
        preconditions: [],
        testData: [{ field: "email", value: "qa@example.com" }],
        steps: [
          { order: 1, action: "Open the login page" },
          { order: 2, action: "Submit valid credentials" },
        ],
        expectedResults: [
          { description: "The dashboard is shown", provenance: { source: "documented" } },
        ],
        evidence: [],
        confidence: 0.9,
        dependencies: [],
        approvalStatus: "pending",
        oracleMode: "requirement",
      },
    });
    // An APPROVED, deterministically interpretable case for the Builder (phase 6).
    design.upsertTestCase({
      projectId: project.id,
      id: "TC-UI-2",
      title: "Email: Not an email",
      testCase: {
        id: "TC-UI-2",
        title: "Email: Not an email",
        objective: "Invalid emails are rejected.",
        priority: "high",
        risk: "high",
        testType: "negative",
        technique: "equivalence_partitioning",
        requirementIds: ["LOGIN-REQ-2"],
        preconditions: [],
        testData: [{ "login.email": "banana" }],
        steps: [{ order: 1, action: 'Enter banana in "Email" and submit the form.' }],
        expectedResults: [
          { description: "Rejected with a validation error.", provenance: { source: "documented", ref: "LOGIN-REQ-2" } },
        ],
        evidence: [],
        confidence: 0.8,
        dependencies: [],
        approvalStatus: "approved",
        oracleMode: "requirement",
      },
    });
    design.setTestCaseStatus(project.id, "TC-UI-2", "approved");

    // Build job handler so the Builder page can run real build jobs (execute=false).
    registerBuildHandler(manager, {
      db,
      policy: {
        enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
        ambiguityPolicy: "flag",
        forbidFragile: true,
      },
    });
    // Maintenance job handler + a seeded repair proposal (phase 9).
    registerMaintenanceHandler(manager, {
      db,
      policy: {
        enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
        ambiguityPolicy: "flag",
        forbidFragile: true,
      },
    });
    const maintenance = createMaintenanceRepository(db);
    maintenance.createProposal({
      id: "prop_ui_1",
      projectId: project.id,
      testId: "REC-UI-1",
      category: "locator_changed",
      kind: "element_candidates",
      elementLogicalId: "login.submit",
      confidence: 0.8,
      diagnosis: {
        category: "locator_changed",
        confidence: 0.8,
        explanation: "The element could not be located with its registered candidates (locator changed).",
        evidence: { error: "locator resolved to 0 elements" },
      },
      original: { candidates: [{ candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0 } }] },
      candidate: { candidates: [{ candidate: { strategy: "testid", value: "login.signIn" }, meta: { rank: 1 } }] },
      changes: [{ path: "candidates", before: ["login.submit"], after: ["login.signIn"] }],
      affectedTests: ["REC-UI-1"],
    });

    // A finished run so the Dashboard has real execution data (phase 10).
    const testRuns = createTestRunsRepository(db);
    const dashboardRun = testRuns.startRun({ projectId: project.id });
    testRuns.addResult({ runId: dashboardRun.id, testId: "REC-UI-1", title: "Recorded login", status: "passed", durationMs: 1200 });
    testRuns.finishRun(dashboardRun.id, { status: "finished" });

    // A testing credential so the Explorer page has real credential data (phase 10).
    const credentials = createCredentialsRepository(db, new CryptoBox("ui-e2e-master-key-1234567890"));
    credentials.create({
      projectId: project.id,
      name: "admin",
      username: "admin@reference.local",
      role: "administrator",
      secret: "Admin#123",
    });

    server = createApp(
      { config: parsed.config, projects, jobs, aiCalls, jobManager: manager, kb, tests, elements, design, maintenance, testRuns, credentials },
      { staticDir: DIST },
    ) as unknown as TestServer;
    await manager.start();
    await server.listen({ port: 0, host: "127.0.0.1" });
    const address = server.server.address() as { port: number } | string | null;
    if (typeof address !== "object" || address === null) throw new Error("no address");
    baseUrl = `http://127.0.0.1:${address.port}`;

    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
  });

  afterAll(async () => {
    await page?.close();
    await browser?.close();
    await server?.close();
    await manager?.stop();
    if (db !== undefined) closeDatabase(db);
  });

  it("serves the built UI shell", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/`);
    await page.getByText("SentinelQA").first().waitFor({ timeout: 10_000 });
    for (const label of ["Projects", "Jobs", "AI Activity", "Settings"]) {
      await page.locator(".nav-link", { hasText: label }).waitFor({ timeout: 5_000 });
    }
  });

  it("creates a project through the real API from the UI", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/projects`);
    await page.getByTestId("project-name-input").fill("ERPNext sandbox");
    await page.getByTestId("project-description-input").fill("Docker benchmark target");
    await page.getByTestId("project-create").click();
    await page
      .getByTestId("project-row")
      .filter({ hasText: "ERPNext sandbox" })
      .waitFor({ timeout: 10_000 });
    await page
      .getByTestId("project-row")
      .filter({ hasText: "Reference App" })
      .waitFor({ timeout: 5_000 });
  });

  it("shows live job progress driven by SSE", async () => {
    if (page === undefined) throw new Error("page missing");
    // Submit a real build job (IR-only) through the API, then watch the UI
    // reach `finished` live via SSE.
    const submitted = await fetch(`${baseUrl}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        kind: "build",
        projectId,
        params: { startUrl: "http://127.0.0.1:9999/", execute: false, caseIds: ["TC-UI-2"] },
      }),
    });
    expect(submitted.status).toBe(201);
    const job = (await submitted.json()) as { id: string };

    await page.goto(`${baseUrl}/jobs`);
    await page.getByTestId(`job-link-${job.id}`).waitFor({ timeout: 10_000 });
    await page.getByTestId(`job-link-${job.id}`).click();

    // The detail page updates via SSE invalidation without manual reload.
    await page.waitForFunction(
      () => {
        const badge = document.querySelector('[data-testid="job-detail"] .badge');
        return badge?.textContent === "finished";
      },
      undefined,
      { timeout: 20_000 },
    );
    await page.getByTestId("job-events").waitFor({ timeout: 5_000 });
    const eventItems = page.locator('[data-testid="job-events"] li');
    const eventCount = await eventItems.count();
    expect(eventCount).toBeGreaterThanOrEqual(4); // queued + running + progress + finished
  });

  it("renders real AI activity (tokens, latency, statuses)", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/ai-activity`);
    await page.getByTestId("ai-summary").waitFor({ timeout: 10_000 });
    const summaryText = await page.getByTestId("ai-summary").innerText();
    expect(summaryText).toContain("1940"); // 1200 + 400 prompt + 340 completion tokens
    expect(summaryText).toContain("1475ms"); // average of 850ms and 2100ms

    const okRow = page.getByTestId("ai-call-row").filter({ hasText: "design.test-cases" });
    await okRow.waitFor({ timeout: 5_000 });
    expect(await okRow.locator(".badge").innerText()).toBe("ok");

    const errorRow = page.getByTestId("ai-call-row").filter({ hasText: "explore.summarize" });
    expect(await errorRow.locator(".badge").innerText()).toBe("error");
  });

  it("shows the sanitized settings view", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/settings`);
    await page.getByText("Effective global configuration").waitFor({ timeout: 10_000 });
    await page.getByText("No providers configured").waitFor({ timeout: 5_000 });
  });

  it("renders the Explorer launch form against real projects", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/explorer`);
    await page.getByTestId("exploration-form").waitFor({ timeout: 10_000 });
    // The project select is populated from the real API.
    const options = page.locator('[data-testid="explore-project-select"] option');
    await page.getByTestId("explore-project-select").waitFor({ timeout: 5_000 });
    // Options populate asynchronously (project list query); poll until present.
    let optionCount = 0;
    for (let attempt = 0; attempt < 50 && optionCount === 0; attempt++) {
      optionCount = await options.count();
      if (optionCount === 0) await new Promise((res) => setTimeout(res, 100));
    }
    // Other tests in this suite may have created extra projects; assert ours is present.
    expect(optionCount).toBeGreaterThanOrEqual(1);
    const optionTexts = await options.allInnerTexts();
    expect(optionTexts).toContain("Reference App");
    expect(await page.getByTestId("explore-url-input").isVisible()).toBe(true);
    expect(await page.getByTestId("explore-submit").isEnabled()).toBe(true);
  });

  it("renders the knowledge graph from real persisted nodes", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/graph`);
    // React Flow renders one .react-flow__node per seeded graph node.
    await page.locator(".react-flow__node").first().waitFor({ timeout: 10_000 });
    const nodeCount = await page.locator(".react-flow__node").count();
    expect(nodeCount).toBe(4); // application, page, state, form
    // The summary line reflects the real counts.
    const summaryText = await page.getByTestId("graph-summary").innerText();
    expect(summaryText).toContain("4 nodes");
    // Clicking a node opens its provenance detail panel.
    await page.locator(".react-flow__node").first().click();
    await page.getByTestId("graph-node-detail").waitFor({ timeout: 5_000 });
    const detailText = await page.getByTestId("graph-node-detail").innerText();
    expect(detailText).toContain("Provenance");
  });

  it("renders the Recorder launch form against real projects", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/record`);
    await page.getByTestId("recording-form").waitFor({ timeout: 10_000 });
    const options = page.locator('[data-testid="record-project-select"] option');
    let optionCount = 0;
    for (let attempt = 0; attempt < 50 && optionCount === 0; attempt++) {
      optionCount = await options.count();
      if (optionCount === 0) await new Promise((res) => setTimeout(res, 100));
    }
    expect(optionCount).toBeGreaterThanOrEqual(1);
    expect(await page.getByTestId("record-url-input").isVisible()).toBe(true);
    expect(await page.getByTestId("record-test-name-input").isVisible()).toBe(true);
    expect(await page.getByTestId("record-start-button").isEnabled()).toBe(true);
  });

  it("reviews a recorded test: steps, provenance, explicit assertion and approval", async () => {
    if (page === undefined) throw new Error("page missing");
    // The tests list shows the seeded recorded test.
    await page.goto(`${baseUrl}/tests`);
    const row = page.getByTestId("test-row").filter({ hasText: "REC-UI-1" });
    await row.waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("test-status-REC-UI-1").innerText()).toBe("draft");

    // Open the review detail.
    await row.locator("a").click();
    await page.getByTestId("test-steps").waitFor({ timeout: 10_000 });
    const steps = page.locator('[data-testid="test-step-item"]');
    expect(await steps.count()).toBe(4); // navigate, fill, click, assert
    // The recorder assertion carries observed provenance (not approved).
    expect(await page.getByTestId("step-provenance-3").innerText()).toBe("observed");

    // Add an explicit human assertion (approved provenance).
    await page.getByTestId("assertion-target-select").selectOption("url");
    await page.getByTestId("assertion-check-select").selectOption("contains");
    await page.getByTestId("assertion-expected-input").fill("/welcome");
    await page.getByTestId("assertion-description-input").fill("lands on welcome");
    await page.getByTestId("assertion-add-button").click();
    await page.getByTestId("assertion-added").waitFor({ timeout: 10_000 });
    // The new step appears with approved provenance.
    await page.getByTestId("step-provenance-4").waitFor({ timeout: 5_000 });
    expect(await page.getByTestId("step-provenance-4").innerText()).toBe("approved");

    // Approve the test through the review lifecycle.
    await page.getByTestId("test-approve-button").click();
    await page
      .getByTestId("test-detail-status")
      .filter({ hasText: "approved" })
      .waitFor({ timeout: 10_000 });
  });

  it("launches a design job from the Designer page against real projects", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/design`);
    await page.getByTestId("design-form").waitFor({ timeout: 10_000 });
    // The project select is populated from the real API.
    const options = page.locator('[data-testid="design-project-select"] option');
    let optionCount = 0;
    for (let attempt = 0; attempt < 50 && optionCount === 0; attempt++) {
      optionCount = await options.count();
      if (optionCount === 0) await new Promise((res) => setTimeout(res, 100));
    }
    expect(optionCount).toBeGreaterThanOrEqual(1);

    // Fill a requirement + a historical bug and launch.
    await page.getByTestId("requirement-id-0").fill("DESIGN-E2E-1");
    await page.getByTestId("requirement-title-0").fill("Customer creation");
    await page.getByTestId("requirement-desc-0").fill("Admin users can create customers with name and email.");
    await page.getByTestId("design-bugs").fill("BUG-E2E | Session leak | Sessions survived logout");
    await page.getByTestId("design-submit").click();
    await page.getByTestId("design-launched").waitFor({ timeout: 10_000 });

    // The job reaches `finished` (deterministic generation, no AI needed).
    const launched = await page.getByTestId("design-launched").innerText();
    const jobId = launched.match(/job (\S+) launched/)?.[1];
    expect(jobId).toBeDefined();
    await page.waitForFunction(
      async (id: string) => {
        const res = await fetch(`/api/jobs/${id}`);
        const record = (await res.json()) as { status: string };
        return record.status === "finished" || record.status === "failed";
      },
      jobId,
      { timeout: 20_000 },
    );
    const final = (await (await page.request.get(`${baseUrl}/api/jobs/${jobId}`)).json()) as { status: string };
    expect(final.status).toBe("finished");

    // The bug regression case was persisted (pending, traceable to the bug).
    const casesRes = await page.request.get(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/test-cases`);
    expect(casesRes.ok()).toBe(true);
    const casesBody = (await casesRes.json()) as { items: Array<{ id: string; title: string; status: string }> };
    expect(casesBody.items.some((item) => item.title.includes("Session leak"))).toBe(true);
  });

  it("reviews generated test cases: technique, provenance and approval lifecycle", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/test-cases`);
    const row = page.getByTestId("test-case-row").filter({ hasText: "TC-UI-1" });
    await row.waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("test-case-status-TC-UI-1").innerText()).toBe("pending");

    // Open the detail: technique, steps and expected results with provenance.
    await row.click();
    await page.getByTestId("test-case-detail").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("case-technique").innerText()).toBe("equivalence_partitioning");
    expect(await page.getByTestId("case-requirements").innerText()).toContain("LOGIN-REQ-1");
    expect(await page.locator('[data-testid="case-step"]').count()).toBe(2);
    const expectedItem = page.getByTestId("case-expected-item").first();
    expect(await expectedItem.innerText()).toContain("documented");

    // Approve through the lifecycle.
    await page.getByTestId("case-approve").click();
    await page
      .getByTestId("test-case-status-TC-UI-1")
      .filter({ hasText: "approved" })
      .waitFor({ timeout: 10_000 });
  });

  it("approves requirements from the Requirements page", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/requirements`);
    const row = page.getByTestId("requirement-row").filter({ hasText: "LOGIN-REQ-1" });
    await row.waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("requirement-status-LOGIN-REQ-1").innerText()).toBe("pending");

    await page.getByTestId("requirement-approve-LOGIN-REQ-1").click();
    await page
      .getByTestId("requirement-status-LOGIN-REQ-1")
      .filter({ hasText: "approved" })
      .waitFor({ timeout: 10_000 });
  });

  it("launches a build job from the Builder page against approved cases", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/build`);
    await page.getByTestId("build-form").waitFor({ timeout: 10_000 });

    // The approved case list is populated from the real API.
    await page.getByTestId("build-case-row").filter({ hasText: "TC-UI-2" }).waitFor({ timeout: 10_000 });
    await page.getByTestId("build-start-url-input").fill("http://127.0.0.1:9999/");
    // Build only the selected case (execute=false keeps the e2e fast).
    await page.getByTestId("build-case-checkbox-TC-UI-2").check();
    await page.getByTestId("build-execute-checkbox").uncheck();
    await page.getByTestId("build-submit").click();
    await page.getByTestId("build-launched").waitFor({ timeout: 10_000 });

    const launched = await page.getByTestId("build-launched").innerText();
    const jobId = launched.match(/job\s+(\S+)\s+launched/)?.[1];
    expect(jobId).toBeDefined();
    await page.waitForFunction(
      async (id: string) => {
        const res = await fetch(`/api/jobs/${id}`);
        const record = (await res.json()) as { status: string };
        return record.status === "finished" || record.status === "failed";
      },
      jobId,
      { timeout: 20_000 },
    );
    const final = (await (await page.request.get(`${baseUrl}/api/jobs/${jobId}`)).json()) as { status: string };
    expect(final.status).toBe("finished");

    // The built test was persisted as a draft test.
    const testsRes = await page.request.get(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/tests`);
    const testsBody = (await testsRes.json()) as { items: Array<{ id: string; status: string }> };
    const built = testsBody.items.find((item) => item.id.includes("TC-UI-2") || item.id.includes("TC-UI2"));
    expect(built).toBeDefined();
    expect(built!.status).toBe("draft");
  });

  it("previews the generated Playwright source from the test detail", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/tests`);
    const row = page.getByTestId("test-row").filter({ hasText: "REC-UI-1" });
    await row.waitFor({ timeout: 10_000 });
    await row.locator("a").click();
    await page.getByTestId("test-steps").waitFor({ timeout: 10_000 });

    await page.getByTestId("show-code-button").click();
    await page.getByTestId("code-preview").waitFor({ timeout: 10_000 });
    const source = await page.getByTestId("code-preview").innerText();
    expect(source).toContain("@playwright/test");
    expect(source).toContain("ctx.page.goto");
  });

  it("reviews a repair proposal and drives its lifecycle (approve → apply → revert)", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/maintenance`);
    await page.getByTestId("maintenance-table").waitFor({ timeout: 10_000 });

    // The seeded locator proposal is listed as proposed.
    const row = page.getByTestId("maintenance-row").filter({ hasText: "prop_ui_1" });
    await row.waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("maintenance-status-prop_ui_1").innerText()).toBe("proposed");

    // Open the detail: diagnosis + the original failure are always visible.
    await row.click();
    await page.getByTestId("maintenance-detail").waitFor({ timeout: 10_000 });
    expect(await page.getByTestId("proposal-original-error").innerText()).toContain("resolved to 0 elements");

    // Apply is disabled until approved (lifecycle enforcement in the UI).
    expect(await page.getByTestId("proposal-apply").isEnabled()).toBe(false);
    await page.getByTestId("proposal-approve").click();
    await page
      .getByTestId("maintenance-status-prop_ui_1")
      .filter({ hasText: "approved" })
      .waitFor({ timeout: 10_000 });

    // Apply mutates the Element Registry candidates.
    await page.getByTestId("proposal-apply").click();
    await page
      .getByTestId("maintenance-status-prop_ui_1")
      .filter({ hasText: "applied" })
      .waitFor({ timeout: 10_000 });
    const elementsRes = await page.request.get(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/elements`);
    const elementsBody = (await elementsRes.json()) as {
      items: Array<{ logicalId: string; candidates: Array<{ candidate: { value?: unknown } }> }>;
    };
    const submit = elementsBody.items.find((item) => item.logicalId === "login.submit");
    expect(submit).toBeDefined();
    expect(submit!.candidates.some((candidate) => candidate.candidate.value === "login.signIn")).toBe(true);

    // Revert restores the original candidates.
    await page.getByTestId("proposal-revert").click();
    await page
      .getByTestId("maintenance-status-prop_ui_1")
      .filter({ hasText: "reverted" })
      .waitFor({ timeout: 10_000 });
    const elementsRes2 = await page.request.get(`${baseUrl}/api/projects/${encodeURIComponent(projectId)}/elements`);
    const elementsBody2 = (await elementsRes2.json()) as {
      items: Array<{ logicalId: string; candidates: Array<{ candidate: { value?: unknown } }> }>;
    };
    const submit2 = elementsBody2.items.find((item) => item.logicalId === "login.submit");
    expect(submit2!.candidates.some((candidate) => candidate.candidate.value === "login.submit")).toBe(true);
    expect(submit2!.candidates.some((candidate) => candidate.candidate.value === "login.signIn")).toBe(false);
  });

  it("renders the dashboard with real aggregated data", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/dashboard`);
    await page.getByTestId("dashboard-stats").waitFor({ timeout: 10_000 });
    // The seeded run is reflected in the recent executions table.
    await page.getByTestId("dashboard-run-row").first().waitFor({ timeout: 10_000 });
    const runsText = await page.getByTestId("dashboard-runs").innerText();
    expect(runsText).toContain("finished"); // the seeded run's status
    // Stats reflect real projects/tests (at least the seeded ones).
    const projectsStat = await page.getByTestId("stat-projects").locator(".summary-value").innerText();
    expect(Number(projectsStat)).toBeGreaterThanOrEqual(1);
    const testsStat = await page.getByTestId("stat-tests").locator(".summary-value").innerText();
    expect(Number(testsStat)).toBeGreaterThanOrEqual(1);
  });

  it("manages testing credentials from the Explorer (phase 10 extension)", async () => {
    if (page === undefined) throw new Error("page missing");
    await page.goto(`${baseUrl}/explorer`);
    const select = page.getByTestId("explore-credential-select");
    await select.waitFor({ timeout: 10_000 });
    // The seeded credential is listed (anonymous option first).
    await expect
      .poll(async () => select.locator("option", { hasText: "admin" }).count(), { timeout: 10_000 })
      .toBe(1);
    expect(await select.locator("option").first().textContent()).toBe("No login (anonymous)");

    // Create a new credential through the inline form.
    await page.getByTestId("explore-credential-new").locator("summary").click();
    await page.getByTestId("cred-name-input").fill("qa-user");
    await page.getByTestId("cred-username-input").fill("qa@sentinel.dev");
    await page.getByTestId("cred-secret-input").fill("qa-secret-123");
    await page.getByTestId("cred-create-button").click();

    // The new credential appears and is auto-selected; the secret is never shown.
    await expect
      .poll(async () => select.locator("option", { hasText: "qa-user (qa@sentinel.dev)" }).count(), { timeout: 10_000 })
      .toBe(1);
    await expect.poll(async () => select.inputValue(), { timeout: 10_000 }).not.toBe("");
    const bodyText = await page.textContent("body");
    expect(bodyText).not.toContain("qa-secret-123");
  });
});