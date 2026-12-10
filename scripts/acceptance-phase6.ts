/**
 * Phase 6 acceptance script (docs/ROADMAP.md §Fase 6).
 *
 * Verifies the acceptance criteria with real executions and NO external
 * network / NO real LLM (the builder core is deterministic; interpretation
 * uses the deterministic template path):
 *
 *  1. Approved reference-app cases are automated end-to-end: design job →
 *     approved negative cases → build job (interpretation → IR → compile →
 *     npm install → Playwright execution) → green run against the served app.
 *  2. An INTENTIONAL bug injected in the reference-app (the login error
 *     message is no longer rendered) makes the negative cases fail their
 *     assertions — and the builder classifies them as `functional_regression`
 *     (NOT `locator_changed`): the app misbehaved, the automation is fine.
 *  3. Bounded correction never modifies expectations: the persisted assertion
 *     steps (target/check/expected/provenance/description) are identical
 *     before and after the failing build (unit tests additionally prove the
 *     correction engine cannot touch them).
 *
 * Prerequisites: pnpm build, reference-app dependencies installed.
 * Run: pnpm acceptance:phase6   (or: npx tsx scripts/acceptance-phase6.ts)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseConfig } from "../packages/config/src/index.js";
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
} from "../packages/db/src/index.js";
import { JobManager } from "../packages/runtime/src/index.js";
import { createApp, registerBuildHandler, registerDesignHandler } from "../packages/server/src/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const REFERENCE_APP = join(ROOT, "apps", "reference-app");
const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

let failures = 0;
function check(label: string, condition: boolean, detail = ""): void {
  const mark = condition ? "✅" : "❌";
  console.log(`  ${mark} ${label}${detail !== "" ? ` — ${detail}` : ""}`);
  if (!condition) failures += 1;
}

/** Serve the built reference-app with SPA fallback (hash routing friendly). */
function startReferenceServer(): Promise<{ server: Server; baseUrl: string }> {
  const distDir = join(REFERENCE_APP, "dist");
  const mime: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".json": "application/json",
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") pathname = "/index.html";
    const filePath = join(distDir, pathname);
    if (!filePath.startsWith(distDir) || !existsSync(filePath)) {
      res.writeHead(200, { "content-type": mime[".html"]! });
      res.end(readFileSync(join(distDir, "index.html")));
      return;
    }
    const extension = pathname.slice(pathname.lastIndexOf("."));
    res.writeHead(200, { "content-type": mime[extension] ?? "application/octet-stream" });
    res.end(readFileSync(filePath));
  });
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        reject(new Error("no address"));
        return;
      }
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${address.port}/` });
    });
  });
}

function buildReferenceApp(): void {
  const viteBin = join(REFERENCE_APP, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(viteBin)) {
    console.error("reference-app dependencies missing — run pnpm install");
    process.exitCode = 1;
    process.exit(1);
  }
  const build = spawnSync(process.execPath, [viteBin, "build"], { cwd: REFERENCE_APP, stdio: "inherit" });
  if (build.status !== 0) {
    console.error("reference-app build failed");
    process.exitCode = 1;
    process.exit(1);
  }
}

/** The login error block in LoginPage.tsx — removed to inject the bug. */
const ERROR_BLOCK = `          {error !== null && (
            <p role="alert" className="error" data-testid="login.errorMessage">
              {error}
            </p>
          )}`;

interface CaseRow {
  id: string;
  title: string;
  status: string;
  testCase: { testType?: string; requirementIds?: string[] };
}

interface TestRow {
  id: string;
  status: string;
  ir: { steps: Array<Record<string, unknown>>; testCaseId?: string };
}

/** Assertion fingerprint: everything except timeoutMs (corrections may raise timeouts). */
function assertionFingerprint(ir: TestRow["ir"]): string {
  return JSON.stringify(
    ir.steps
      .filter((step) => step["kind"] === "assert")
      .map((step) => {
        const { timeoutMs: _ignored, ...rest } = step;
        void _ignored;
        return rest;
      }),
  );
}

async function main(): Promise<void> {
  console.log("[1/9] Building the reference-app (vite build)…");
  buildReferenceApp();

  const { server: refServer, baseUrl: referenceUrl } = await startReferenceServer();
  console.log(`      reference-app served at ${referenceUrl}`);

  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed");

  const db = openDatabase(":memory:");
  migrate(db);
  const projects = createProjectsRepository(db);
  const design = createDesignRepository(db);
  const elements = createElementsRepository(db, {
    enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
    ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
    forbidFragile: parsed.config.locatorPolicy.forbidFragile,
  });
  const tests = createTestsRepository(db);
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 10, stopTimeoutMs: 5000 });
  registerDesignHandler(jobManager, { db });
  registerBuildHandler(jobManager, {
    db,
    policy: {
      enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
      ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
      forbidFragile: parsed.config.locatorPolicy.forbidFragile,
    },
  });
  const app = createApp({
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager,
    design,
    elements,
    tests,
  });
  await jobManager.start();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const apiAddress = app.server.address();
  if (typeof apiAddress !== "object" || apiAddress === null) throw new Error("no address");
  const apiUrl = `http://127.0.0.1:${apiAddress.port}`;
  console.log(`      SentinelQA API at ${apiUrl}`);

  const project = projects.create({ name: "Acceptance Builder", description: "phase 6 acceptance" });
  const projectDir = mkdtempSync(join(tmpdir(), "sentinelqa-phase6-"));
  const loginPagePath = join(REFERENCE_APP, "src", "pages", "LoginPage.tsx");
  const originalLoginPage = readFileSync(loginPagePath, "utf8");

  async function api(method: string, path: string, payload?: unknown): Promise<Response> {
    return fetch(`${apiUrl}${path}`, {
      method,
      ...(payload !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
  }

  async function submitJob(kind: string, params: Record<string, unknown>): Promise<string> {
    const submit = await api("POST", "/api/jobs", { kind, projectId: project.id, params });
    if (submit.status !== 201) throw new Error(`${kind} job submit failed: ${submit.status} ${await submit.text()}`);
    const job = (await submit.json()) as { id: string };
    return job.id;
  }

  async function awaitJob(jobId: string): Promise<Record<string, unknown>> {
    let record: Record<string, unknown> = {};
    // Up to 4 minutes: build jobs include npm install + Playwright execution.
    for (let attempt = 0; attempt < 2400; attempt++) {
      record = (await (await api("GET", `/api/jobs/${jobId}`)).json()) as Record<string, unknown>;
      if (["finished", "failed", "cancelled"].includes(record["status"] as string)) break;
      await sleep(100);
    }
    return record;
  }

  async function jobReport(jobId: string): Promise<Record<string, unknown> | undefined> {
    const events = (await (await api("GET", `/api/jobs/${jobId}/events`)).json()) as { items: Array<{ payload: unknown }> };
    let last: Record<string, unknown> | undefined;
    for (const event of events.items) {
      const progress = (event.payload as { progress?: { build?: Record<string, unknown> } }).progress;
      if (progress?.build !== undefined) last = progress.build;
    }
    return last;
  }

  let succeeded = false;
  try {
    // -- Criterion 1 (setup): elements + design + approval -------------------
    console.log("[2/9] Seeding the Element Registry (recorded knowledge)…");
    for (const [logicalId, role, accessibleName] of [
      ["login.email", "textbox", "Email"],
      ["login.password", "textbox", "Password"],
      ["login.submit", "button", "Sign in"],
      ["login.errorMessage", "alert", null],
    ] as Array<[string, string, string | null]>) {
      elements.create({
        projectId: project.id,
        logicalId,
        description: accessibleName ?? "Login error",
        role,
        accessibleName,
        candidates: [{ candidate: { strategy: "testid", value: logicalId }, meta: { rank: 0, source: "recorder" } }],
      });
    }
    check("4 reference-app elements registered", elements.listByProject(project.id).length === 4);

    console.log("[3/9] Designing reference-app cases and approving the negative ones…");
    const designJob = await submitJob("design", {
      input: {
        requirements: [
          {
            id: "REQ-LOGIN",
            title: "Login",
            description: "Users sign in with email and password; invalid credentials are rejected with a validation error.",
            source: "acceptance_criteria",
          },
        ],
        parameters: [
          {
            id: "login.email",
            name: "Email",
            kind: "email",
            requirementIds: ["REQ-LOGIN"],
            partitions: [
              { id: "valid", label: "Valid email", exampleValues: ["admin@reference.local"], valid: true },
              { id: "invalid", label: "Not an email", exampleValues: ["banana"], valid: false },
            ],
            rules: [],
            risk: "high",
          },
          {
            id: "login.password",
            name: "Password",
            kind: "text",
            requirementIds: ["REQ-LOGIN"],
            partitions: [
              { id: "strong", label: "Strong password", exampleValues: ["Admin#123"], valid: true },
              { id: "weak", label: "Weak password", exampleValues: ["123"], valid: false },
            ],
            rules: [],
            risk: "high",
          },
        ],
      },
      techniques: ["equivalence_partitioning"],
    });
    const designRecord = await awaitJob(designJob);
    check("design job finished", designRecord["status"] === "finished", String(designRecord["status"]));

    const casesResponse = await api("GET", `/api/projects/${project.id}/test-cases`);
    const cases = ((await casesResponse.json()) as { items: CaseRow[] }).items;
    const negatives = cases.filter((testCase) => testCase.testCase.testType === "negative");
    check("4 EP cases designed (2 negative)", cases.length === 4 && negatives.length === 2, `${cases.length} cases`);
    for (const testCase of cases) {
      const approve = await api("PATCH", `/api/projects/${project.id}/test-cases/${testCase.id}`, { status: "approved" });
      expect2(approve.status === 200, `case ${testCase.id} approved`);
    }

    // -- Criterion 1: build the approved cases end to end --------------------
    console.log("[4/9] Building the approved cases (IR → compile → npm install → execution)…");
    const startUrl = `${referenceUrl}#/login`;
    const buildJob1 = await submitJob("build", {
      startUrl,
      outputDir: projectDir,
      execute: true,
      runTimeoutMs: 180_000,
    });
    const build1 = await awaitJob(buildJob1);
    check("build job finished", build1["status"] === "finished", String(build1["status"]));
    if (build1["status"] !== "finished") throw new Error(`build job ended as ${build1["status"]}`);

    const report1 = await jobReport(buildJob1);
    const built1 = report1?.["built"] as number | undefined;
    const unbuilt1 = report1?.["unbuilt"] as Array<{ testCaseId: string }> | undefined;
    check("2 negative cases built (functional cases need more knowledge)", built1 === 2, `${built1} built`);
    check(
      "2 functional cases reported unbuilt (no deterministic mapping)",
      unbuilt1?.length === 2,
      unbuilt1?.map((item) => item.testCaseId).join(", ") ?? "",
    );
    const results1 = report1?.["results"] as Array<{ status: string; testId: string | null }> | undefined;
    check("Playwright run executed", results1 !== undefined && results1.length === 2, `${results1?.length} results`);
    check(
      "both negative cases pass against the healthy app",
      results1 !== undefined && results1.every((result) => result.status === "passed"),
      results1?.map((result) => `${result.testId}:${result.status}`).join(", ") ?? "",
    );

    console.log("[5/9] Verifying persisted built tests (draft) + code preview…");
    const builtTests = tests.listTests(project.id);
    check("2 draft tests persisted", builtTests.length === 2 && builtTests.every((record) => record.status === "draft"));
    const baseline = new Map(builtTests.map((record) => [record.id, assertionFingerprint(record.ir as never)]));
    check("baseline assertion fingerprints captured", baseline.size === 2);

    const previewResponse = await api("GET", `/api/projects/${project.id}/tests/${builtTests[0]!.id}/code`);
    check("code preview endpoint works", previewResponse.status === 200);
    if (previewResponse.status === 200) {
      const preview = (await previewResponse.json()) as { source: string };
      check("generated source contains Playwright test", preview.source.includes("@playwright/test") && preview.source.includes("toBeVisible"));
    }

    // -- Criteria 2+3: intentional bug → functional regression ---------------
    console.log("[6/9] Injecting an intentional bug (login error message never rendered)…");
    if (!originalLoginPage.includes(ERROR_BLOCK)) {
      throw new Error("LoginPage.tsx does not contain the expected error block — cannot inject the bug");
    }
    writeFileSync(loginPagePath, originalLoginPage.replace(ERROR_BLOCK, "          {/* BUG (injected): error display removed */}"));
    buildReferenceApp();
    check("bug injected and reference-app rebuilt", true);

    console.log("[7/9] Rebuilding the same cases against the buggy app…");
    const buildJob2 = await submitJob("build", {
      startUrl,
      outputDir: projectDir,
      execute: true,
      skipInstall: true,
      runTimeoutMs: 180_000,
    });
    const build2 = await awaitJob(buildJob2);
    check("second build job finished", build2["status"] === "finished", String(build2["status"]));

    const report2 = await jobReport(buildJob2);
    const classifications = report2?.["classifications"] as Array<{ category: string; explanation: string }> | undefined;
    check("failures classified", classifications !== undefined && classifications.length === 2, `${classifications?.length} classifications`);
    check(
      "bug → functional regression (NOT locator changed)",
      classifications !== undefined &&
        classifications.every((failure) => failure.category === "functional_regression") &&
        !classifications.some((failure) => failure.category === "locator_changed"),
      classifications?.map((failure) => failure.category).join(", ") ?? "",
    );
    const corrections2 = report2?.["corrections"] as unknown[] | undefined;
    check("no corrections applied to a functional regression", corrections2 !== undefined && corrections2.length === 0);

    console.log("[8/9] Verifying expectations were never modified…");
    const afterTests = tests.listTests(project.id);
    let immutable = afterTests.length === 2;
    for (const record of afterTests) {
      const before = baseline.get(record.id);
      const after = assertionFingerprint(record.ir as never);
      if (before !== after) immutable = false;
    }
    check("assertion steps identical before/after the failing build", immutable);

    succeeded = true;
    console.log("\nPHASE 6 ACCEPTANCE: PASS ✅");
    console.log("  - Approved reference-app cases automated end-to-end (IR → compile → execution, green).");
    console.log("  - Intentional app bug classified as functional regression; expectations untouched.");
  } finally {
    // Always restore the reference-app source (even when a check fails).
    if (readFileSync(loginPagePath, "utf8") !== originalLoginPage) {
      writeFileSync(loginPagePath, originalLoginPage);
      try {
        buildReferenceApp();
      } catch {
        // best effort restoration
      }
    }
    rmSync(projectDir, { recursive: true, force: true });
    await app.close().catch(() => undefined);
    await jobManager.stop().catch(() => undefined);
    refServer.close();
    closeDatabase(db);
  }

  if (!succeeded || failures > 0) {
    console.error(`\nPHASE 6 ACCEPTANCE: FAIL ❌ (${failures} failed check(s))`);
    process.exitCode = 1;
  }
  // Explicit exit: keep-alive sockets must not outlive the checks.
  process.exit(process.exitCode ?? 0);
}

/** Local expect shim (the acceptance script avoids vitest globals). */
function expect2(condition: boolean, label: string): void {
  if (!condition) throw new Error(`acceptance precondition failed: ${label}`);
}

main().catch((error: unknown) => {
  console.error("\nPHASE 6 ACCEPTANCE: FAIL");
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
