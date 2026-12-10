/**
 * Phase 8 acceptance script (docs/ROADMAP.md §Fase 8).
 *
 * Verifies the acceptance criteria with real executions and NO external
 * network / NO real LLM:
 *
 *  1. REAL quality report per suite (executed, not invented): a compiled
 *     reference-app suite is run through the "quality" job (static analysis +
 *     repeated execution + observed coverage) and the report's checks/score
 *     come from those real runs.
 *  2. A test deliberately weakened to only a `toBeVisible`-style assertion is
 *     FLAGGED by the quality engine (assertions-weak).
 *  3. A controlled mutation of the reference-app (login accepts ANY password)
 *     is DETECTED by the suite: the negative-login test fails against it.
 *
 * Prerequisites: pnpm build, reference-app dependencies installed.
 * Run: pnpm acceptance:phase8   (or: npx tsx scripts/acceptance-phase8.ts)
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileProject } from "../packages/compiler/src/index.js";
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
import { analyzeAssertions, runMutationTests, type SourceMutation } from "../packages/quality/src/index.js";
import { parseTestIr } from "../packages/ir/src/index.js";
import { runSuite } from "../packages/runner/src/index.js";
import { JobManager } from "../packages/runtime/src/index.js";
import { createApp, registerQualityHandler } from "../packages/server/src/index.js";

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
  const build = spawnSync(process.execPath, [viteBin, "build"], { cwd: REFERENCE_APP, stdio: "pipe" });
  if (build.status !== 0) {
    console.error("reference-app build failed:", build.stderr?.toString().slice(0, 400));
    process.exitCode = 1;
    process.exit(1);
  }
}

/** The login password check in api.ts — removed to inject the mutation. */
const PASSWORD_CHECK = "candidate.email === normalized && candidate.password === password";
const PASSWORD_CHECK_MUTATED = "candidate.email === normalized";

async function main(): Promise<void> {
  console.log("[1/8] Building the reference-app (vite build)…");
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

  const project = projects.create({ name: "Acceptance Quality", description: "phase 8 acceptance" });

  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 10, stopTimeoutMs: 5000 });
  registerQualityHandler(jobManager, {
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

  const projectDir = mkdtempSync(join(tmpdir(), "sentinelqa-phase8-"));
  const apiPath = join(REFERENCE_APP, "src", "api.ts");
  const originalApi = readFileSync(apiPath, "utf8");

  async function api(method: string, path: string, payload?: unknown): Promise<Response> {
    return fetch(`${apiUrl}${path}`, {
      method,
      ...(payload !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
  }

  let succeeded = false;
  try {
    // -- Setup: elements + requirement --------------------------------------
    console.log("[2/8] Seeding the Element Registry + requirement…");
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
    design.upsertRequirement({
      projectId: project.id,
      id: "REQ-LOGIN",
      title: "Login",
      description: "Users sign in with email and password; invalid credentials are rejected.",
      source: "acceptance_criteria",
    });
    check("4 elements + 1 requirement seeded", elements.listByProject(project.id).length === 4);

    // -- Build the reference-app suite (IR) ---------------------------------
    console.log("[3/8] Authoring the reference-app login suite (Test IR)…");
    const loginUrl = `${referenceUrl}#/login`;
    const suiteIrs = [
      {
        schemaVersion: "1",
        id: "AUTH-001",
        name: "Valid credentials reach the dashboard",
        suite: "auth",
        requirements: ["REQ-LOGIN"],
        priority: "high",
        tags: ["login"],
        oracleMode: "requirement",
        variables: {},
        data: {},
        setup: [],
        steps: [
          { kind: "navigate", target: loginUrl },
          { kind: "fill", element: "login.email", value: "admin@reference.local" },
          { kind: "fill", element: "login.password", value: "Admin#123" },
          { kind: "click", element: "login.submit" },
          { kind: "waitFor", url: "/dashboard", timeoutMs: 10_000 },
          {
            kind: "assert",
            target: { url: true },
            check: "contains",
            expected: "/dashboard",
            provenance: { source: "documented", ref: "REQ-LOGIN" },
          },
        ],
        teardown: [],
        metadata: { generatedBy: "manual" },
      },
      {
        schemaVersion: "1",
        id: "AUTH-002",
        name: "Invalid credentials are rejected with a validation error",
        suite: "auth",
        requirements: ["REQ-LOGIN"],
        priority: "high",
        tags: ["login", "negative"],
        oracleMode: "requirement",
        variables: {},
        data: {},
        setup: [],
        steps: [
          { kind: "navigate", target: loginUrl },
          { kind: "fill", element: "login.email", value: "admin@reference.local" },
          { kind: "fill", element: "login.password", value: "WrongPass#1" },
          { kind: "click", element: "login.submit" },
          {
            kind: "assert",
            target: { element: "login.errorMessage" },
            check: "contains",
            expected: "Invalid credentials",
            provenance: { source: "documented", ref: "REQ-LOGIN" },
          },
        ],
        teardown: [],
        metadata: { generatedBy: "manual" },
      },
      {
        // DELIBERATELY WEAKENED: only a stateless visibility assertion.
        schemaVersion: "1",
        id: "AUTH-003",
        name: "Login form renders (weakened)",
        suite: "auth",
        requirements: [],
        priority: "low",
        tags: ["login", "weak"],
        oracleMode: "characterization",
        variables: {},
        data: {},
        setup: [],
        steps: [
          { kind: "navigate", target: loginUrl },
          {
            kind: "assert",
            target: { element: "login.submit" },
            check: "visible",
            provenance: { source: "observed" },
          },
        ],
        teardown: [],
        metadata: { generatedBy: "manual" },
      },
    ];

    // Persist the tests (the quality job reads them from the repository).
    for (const ir of suiteIrs) {
      tests.createTest({
        projectId: project.id,
        id: ir.id,
        suite: ir.suite,
        name: ir.name,
        ir,
        status: "approved",
      });
    }
    check("3 tests persisted in the suite", tests.listTests(project.id).length === 3);

    // Compile to a standalone Playwright project + install dependencies.
    const elementInputs = elements.listByProject(project.id).map((element) => ({
      logicalId: element.logicalId,
      description: element.description,
      candidates: element.candidates,
    }));
    const compiled = await compileProject({
      projectName: "Phase 8 Acceptance",
      outputDir: projectDir,
      baseUrl: referenceUrl,
      tests: suiteIrs,
      elements: elementInputs,
      policy: {
        enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
        ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
        forbidFragile: parsed.config.locatorPolicy.forbidFragile,
      },
    });
    check("suite compiled to a Playwright project", compiled.ok, compiled.diagnostics.map((d) => d.message).join("; "));
    if (!compiled.ok) throw new Error("compilation failed");

    console.log("      npm install in the generated project…");
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
      cwd: projectDir,
      stdio: "pipe",
      shell: true,
      timeout: 300_000,
    });
    if (install.status !== 0) throw new Error(`npm install failed: ${install.stderr?.toString().slice(0, 400)}`);

    // -- Baseline run (sanity: the suite is green) --------------------------
    console.log("[4/8] Baseline run of the compiled suite…");
    const baseline = await runSuite({ projectDir, timeoutMs: 180_000 });
    const baselineFailed = baseline.results
      .filter((result) => result.status === "failed" || result.status === "flaky")
      .map((result) => result.testId ?? "(unknown)");
    check("baseline suite is green", baseline.outcome === "finished" && baselineFailed.length === 0, baselineFailed.join(", "));

    // -- Criterion 1 + 2: quality job → real report + weak test flagged -----
    console.log("[5/8] Submitting the quality job (static + repeated execution + coverage)…");
    const submit = await api("POST", "/api/jobs", {
      kind: "quality",
      projectId: project.id,
      params: { projectDir, repeats: 2, isolation: false, runTimeoutMs: 180_000 },
    });
    if (submit.status !== 201) throw new Error(`quality job submit failed: ${submit.status} ${await submit.text()}`);
    const job = (await submit.json()) as { id: string };

    let jobRecord: Record<string, unknown> = {};
    for (let attempt = 0; attempt < 2400; attempt++) {
      jobRecord = (await (await api("GET", `/api/jobs/${job.id}`)).json()) as Record<string, unknown>;
      if (["finished", "failed", "cancelled"].includes(jobRecord["status"] as string)) break;
      await sleep(100);
    }
    check("quality job finished", jobRecord["status"] === "finished", String(jobRecord["status"]));

    const events = (await (await api("GET", `/api/jobs/${job.id}/events`)).json()) as { items: Array<{ payload: unknown }> };
    let lastQuality: Record<string, unknown> | undefined;
    for (const event of events.items) {
      const progress = (event.payload as { progress?: { quality?: Record<string, unknown> } }).progress;
      if (progress?.quality !== undefined) lastQuality = progress.quality;
    }
    const qualityReport = lastQuality?.["report"] as
      | {
          testCount: number;
          checks: Array<{ id: string; status: string; testIds?: string[] }>;
          summary: { totalChecks: number; passed: number; failed: number; warned: number; score: number };
          coverage: { observed: { requirementsCovered: string[]; requirementsTotal: number } };
        }
      | undefined;

    check("quality report produced", qualityReport !== undefined);
    if (qualityReport !== undefined) {
      check("report analyzed all 3 tests", qualityReport.testCount === 3, String(qualityReport.testCount));
      // Criterion 1: the report is assembled from real checks (score derived).
      const expectedScore =
        qualityReport.summary.totalChecks === 0
          ? 1
          : (qualityReport.summary.passed + 0.5 * qualityReport.summary.warned) / qualityReport.summary.totalChecks;
      check(
        "score is derived from the real checks (not invented)",
        Math.abs(qualityReport.summary.score - expectedScore) < 1e-9,
        `score=${qualityReport.summary.score.toFixed(3)}`,
      );
      check("static analysis ran", qualityReport.checks.some((c) => c.id === "schema"));
      check("flakiness analyzed from repeated runs", qualityReport.checks.some((c) => c.id === "flakiness"));
      // Criterion 1 (coverage): observed requirement coverage from real refs.
      check(
        "observed coverage reflects the requirement references",
        qualityReport.coverage.observed.requirementsCovered.includes("REQ-LOGIN"),
        qualityReport.coverage.observed.requirementsCovered.join(", "),
      );
      // Criterion 2: the deliberately weakened test is flagged.
      const weak = qualityReport.checks.find((c) => c.id === "assertions-weak");
      check("weakened test (visible-only assertion) is flagged", weak !== undefined && weak.testIds?.includes("AUTH-003"));
    }

    // Criterion 2 (focused): the engine flags the weakened assertion directly.
    const weakIr = parseTestIr({
      schemaVersion: "1",
      id: "WEAK-X",
      name: "weakened",
      suite: "auth",
      requirements: [],
      priority: "low",
      tags: [],
      oracleMode: "characterization",
      variables: {},
      data: {},
      setup: [],
      steps: [
        { kind: "navigate", target: loginUrl },
        { kind: "assert", target: { element: "login.submit" }, check: "visible", provenance: { source: "observed" } },
      ],
      teardown: [],
      metadata: { generatedBy: "manual" },
    });
    const weakChecks = analyzeAssertions([weakIr]);
    const weakDirect = weakChecks.find((c) => c.id === "assertions-weak");
    check("analyzeAssertions flags a toBeVisible-only test", weakDirect?.status === "warn" && weakDirect.testIds?.includes("WEAK-X"));

    // -- Criterion 3: mutation testing → detected by the suite --------------
    console.log("[7/8] Mutation testing: login accepts ANY password…");
    if (!originalApi.includes(PASSWORD_CHECK)) {
      throw new Error("api.ts does not contain the expected password check — cannot inject the mutation");
    }
    const mutation: SourceMutation = {
      id: "M-LOGIN-ANY-PASSWORD",
      description: "Login ignores the password (any password accepted for a known email).",
      file: "src/api.ts",
      find: PASSWORD_CHECK,
      replaceWith: PASSWORD_CHECK_MUTATED,
    };
    const mutationOutcomes = await runMutationTests({
      mutations: [mutation],
      readFile: (path) => readFileSync(join(REFERENCE_APP, path), "utf8"),
      writeFile: (path, content) => writeFileSync(join(REFERENCE_APP, path), content),
      baselineFailures: baselineFailed,
      runSuite: async () => {
        // Rebuild the reference-app so the served dist reflects the mutation.
        buildReferenceApp();
        const run = await runSuite({ projectDir, timeoutMs: 180_000 });
        return run.results
          .filter((result) => result.status === "failed" || result.status === "flaky")
          .map((result) => result.testId ?? "(unknown)");
      },
    });
    const outcome = mutationOutcomes[0]!;
    check("mutation applied", !outcome.applicationFailed);
    check(
      "mutation DETECTED by the suite (negative-login test fails)",
      outcome.detected && outcome.detectedBy.includes("AUTH-002"),
      outcome.detectedBy.join(", "),
    );
    check("positive-login test still passes under the mutation", !outcome.detectedBy.includes("AUTH-001"));

    succeeded = true;
    console.log("\nPHASE 8 ACCEPTANCE: PASS ✅");
    console.log("  - Real quality report per suite (executed checks + observed coverage).");
    console.log("  - Weakened (visible-only) test flagged by the quality engine.");
    console.log("  - Controlled reference-app mutation detected by the suite.");
  } finally {
    // Always restore the reference-app source AND rebuild (dist back to healthy).
    if (readFileSync(apiPath, "utf8") !== originalApi) {
      writeFileSync(apiPath, originalApi);
    }
    try {
      buildReferenceApp();
    } catch {
      // best-effort restoration
    }
    rmSync(projectDir, { recursive: true, force: true });
    await app.close().catch(() => undefined);
    await jobManager.stop().catch(() => undefined);
    refServer.close();
    closeDatabase(db);
  }

  if (!succeeded || failures > 0) {
    console.error(`\nPHASE 8 ACCEPTANCE: FAIL ❌ (${failures} failed check(s))`);
    process.exitCode = 1;
  }
  // Explicit exit: keep-alive sockets must not outlive the checks.
  process.exit(process.exitCode ?? 0);
}

main().catch((error: unknown) => {
  console.error("\nPHASE 8 ACCEPTANCE: FAIL");
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
