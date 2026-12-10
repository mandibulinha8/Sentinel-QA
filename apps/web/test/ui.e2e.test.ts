import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createJobsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
} from "@sentinelqa/db";
import { JobManager, type JobContext } from "@sentinelqa/runtime";
import { createApp } from "@sentinelqa/server";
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
    manager.registerHandler("build", async (ctx: JobContext) => {
      for (let step = 1; step <= 3; step++) {
        await ctx.checkpoint();
        ctx.useActions();
        ctx.report({ step, of: 3 });
        await new Promise((res) => setTimeout(res, 60));
      }
    });
    const aiCalls = createAiCallsRepository(db);
    const projects = createProjectsRepository(db);
    projects.create({ name: "Reference App", description: "benchmark target" });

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

    server = createApp(
      { config: parsed.config, projects, jobs, aiCalls, jobManager: manager },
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
    // Submit a job through the API, then watch the UI reach `finished` live.
    const submitted = await fetch(`${baseUrl}/api/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "build", params: { target: "e2e" } }),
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
});