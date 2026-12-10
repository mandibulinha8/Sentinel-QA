/**
 * Phase 9 acceptance script (docs/ROADMAP.md §Fase 9).
 *
 * Verifies the acceptance criteria with real executions and NO external
 * network / NO real LLM:
 *
 *  1. A CONTROLLED locator change in the reference-app (the login submit
 *     button's data-testid is renamed) makes the test fail; the maintenance
 *     job diagnoses it as `locator_changed` and creates a reviewable repair
 *     proposal (re-exploration discovered the new locator).
 *  2. The proposal is approvable: approve → apply updates the Element
 *     Registry candidates; recompiling + re-running makes the test GREEN.
 *  3. Reverting restores the original candidates (functional revert).
 *  4. A functional failure is NEVER "repaired": the maintenance job reports
 *     `functional_regression` and creates NO proposal (assertions untouched).
 *
 * Prerequisites: pnpm build, reference-app dependencies installed.
 * Run: pnpm acceptance:phase9   (or: npx tsx scripts/acceptance-phase9.ts)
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
  createElementsRepository,
  createJobsRepository,
  createMaintenanceRepository,
  createProjectsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
} from "../packages/db/src/index.js";
import { runSuite } from "../packages/runner/src/index.js";
import { JobManager } from "../packages/runtime/src/index.js";
import { createApp, registerMaintenanceHandler } from "../packages/server/src/index.js";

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

/** The login submit testid in LoginPage.tsx — renamed to inject the change. */
const SUBMIT_TESTID = 'data-testid="login.submit"';
const SUBMIT_TESTID_CHANGED = 'data-testid="login.signIn"';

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
  const elements = createElementsRepository(db, {
    enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
    ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
    forbidFragile: parsed.config.locatorPolicy.forbidFragile,
  });
  const tests = createTestsRepository(db);
  const maintenance = createMaintenanceRepository(db);
  const jobs = createJobsRepository(db);

  const project = projects.create({ name: "Acceptance Maintenance", description: "phase 9 acceptance" });

  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 10, stopTimeoutMs: 5000 });
  registerMaintenanceHandler(jobManager, {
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
    elements,
    tests,
    maintenance,
  });
  await jobManager.start();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const apiAddress = app.server.address();
  if (typeof apiAddress !== "object" || apiAddress === null) throw new Error("no address");
  const apiUrl = `http://127.0.0.1:${apiAddress.port}`;
  console.log(`      SentinelQA API at ${apiUrl}`);

  const projectDir = mkdtempSync(join(tmpdir(), "sentinelqa-phase9-"));
  const loginPagePath = join(REFERENCE_APP, "src", "pages", "LoginPage.tsx");
  const originalLoginPage = readFileSync(loginPagePath, "utf8");

  async function api(method: string, path: string, payload?: unknown): Promise<Response> {
    return fetch(`${apiUrl}${path}`, {
      method,
      ...(payload !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
  }

  /** Submits a maintenance job and waits for it to finish; returns the diagnoses. */
  async function runMaintenanceJob(params: Record<string, unknown>): Promise<Array<Record<string, unknown>>> {
    const job = jobManager.submit({ kind: "maintenance", projectId: project.id, params });
    for (let attempt = 0; attempt < 600; attempt++) {
      const record = jobs.get(job.id);
      if (record !== undefined && ["finished", "failed", "cancelled"].includes(record.status)) {
        if (record.status !== "finished") throw new Error(`maintenance job ended as ${record.status}: ${record.error ?? ""}`);
        const progress = record.progress as { maintenance?: { diagnoses?: Array<Record<string, unknown>> } } | null;
        return progress?.maintenance?.diagnoses ?? [];
      }
      await sleep(50);
    }
    throw new Error("maintenance job timed out");
  }

  let succeeded = false;
  try {
    // -- Setup: element + test IR + compile ---------------------------------
    console.log("[2/9] Seeding the element + login test, compiling the suite…");
    elements.create({
      projectId: project.id,
      logicalId: "login.submit",
      description: "Sign in",
      role: "button",
      accessibleName: "Sign in",
      candidates: [{ candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0, source: "recorder" } }],
    });
    const loginIr = {
      schemaVersion: "1",
      id: "AUTH-LOC",
      name: "Valid credentials reach the dashboard",
      suite: "auth",
      requirements: [],
      priority: "high",
      tags: ["login"],
      oracleMode: "requirement",
      variables: {},
      data: {},
      setup: [],
      steps: [
        { kind: "navigate", target: `${referenceUrl}#/login` },
        { kind: "fill", element: "login.email", value: "admin@reference.local" },
        { kind: "fill", element: "login.password", value: "Admin#123" },
        { kind: "click", element: "login.submit" },
        { kind: "waitFor", url: "/dashboard", timeoutMs: 10_000 },
        {
          kind: "assert",
          target: { url: true },
          check: "contains",
          expected: "/dashboard",
          provenance: { source: "documented" },
        },
      ],
      teardown: [],
      metadata: { generatedBy: "manual" },
    };
    // The test also fills login.email / login.password: register them too.
    for (const [logicalId, role, accessibleName] of [
      ["login.email", "textbox", "Email"],
      ["login.password", "textbox", "Password"],
    ] as Array<[string, string, string]>) {
      elements.create({
        projectId: project.id,
        logicalId,
        description: accessibleName,
        role,
        accessibleName,
        candidates: [{ candidate: { strategy: "testid", value: logicalId }, meta: { rank: 0, source: "recorder" } }],
      });
    }
    tests.createTest({ projectId: project.id, id: "AUTH-LOC", suite: "auth", name: "AUTH-LOC", ir: loginIr, status: "approved" });

    const elementInputs = () =>
      elements.listByProject(project.id).map((element) => ({
        logicalId: element.logicalId,
        description: element.description,
        candidates: element.candidates,
      }));

    const compiled = await compileProject({
      projectName: "Phase 9 Acceptance",
      outputDir: projectDir,
      baseUrl: referenceUrl,
      tests: [loginIr],
      elements: elementInputs(),
      policy: {
        enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
        ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
        forbidFragile: parsed.config.locatorPolicy.forbidFragile,
      },
    });
    check("suite compiled", compiled.ok, compiled.diagnostics.map((d) => d.message).join("; "));
    if (!compiled.ok) throw new Error("compilation failed");

    console.log("      npm install in the generated project…");
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
      cwd: projectDir,
      stdio: "pipe",
      shell: true,
      timeout: 300_000,
    });
    if (install.status !== 0) throw new Error(`npm install failed: ${install.stderr?.toString().slice(0, 400)}`);

    // -- Baseline: the suite is green before the locator change -------------
    console.log("[3/9] Baseline run (healthy app)…");
    const baseline = await runSuite({ projectDir, timeoutMs: 120_000 });
    check("baseline suite is green", baseline.outcome === "finished");

    // -- Inject the controlled locator change -------------------------------
    console.log("[4/9] Injecting a controlled locator change (login.submit → login.signIn)…");
    if (!originalLoginPage.includes(SUBMIT_TESTID)) {
      throw new Error("LoginPage.tsx does not contain the expected submit testid");
    }
    writeFileSync(loginPagePath, originalLoginPage.replace(SUBMIT_TESTID, SUBMIT_TESTID_CHANGED));
    buildReferenceApp();

    const failing = await runSuite({ projectDir, timeoutMs: 120_000 });
    const failedResult = failing.results.find((result) => result.status === "failed");
    check("test fails after the locator change", failedResult !== undefined, failedResult?.error?.slice(0, 60) ?? "");

    // -- Maintenance job: diagnose + propose --------------------------------
    console.log("[5/9] Maintenance job: diagnosing + proposing a repair…");
    const diagnoses = await runMaintenanceJob({
      failures: [
        {
          testId: "AUTH-LOC",
          error: failedResult?.error ?? "locator resolved to 0 elements",
          elementLogicalId: "login.submit",
        },
      ],
      // Re-exploration discovered the new locator for the submit button.
      discoveredCandidates: {
        "login.submit": [{ candidate: { strategy: "testid", value: "login.signIn" }, meta: { rank: 0, source: "ai" } }],
      },
    });
    check("diagnosis is locator_changed", diagnoses[0]?.["category"] === "locator_changed", String(diagnoses[0]?.["category"]));
    check("diagnosis is repairable", diagnoses[0]?.["repairable"] === true);
    const proposalId = diagnoses[0]?.["proposalId"] as string | null;
    check("a repair proposal was created", proposalId !== null && proposalId !== undefined, String(proposalId));
    if (proposalId === null || proposalId === undefined) throw new Error("no proposal created");

    // -- Approve + apply (lifecycle routes) ---------------------------------
    console.log("[6/9] Approving + applying the proposal (Element Registry updated)…");
    const approve = await api("POST", `/api/projects/${project.id}/maintenance/proposals/${proposalId}/approve`);
    check("proposal approved", approve.status === 200, String(approve.status));
    const apply = await api("POST", `/api/projects/${project.id}/maintenance/proposals/${proposalId}/apply`);
    check("proposal applied", apply.status === 200, String(apply.status));

    const submitElement = elements.getByLogicalId(project.id, "login.submit")!;
    const candidateValues = submitElement.candidates.map((located) => located.candidate);
    check(
      "element candidates updated to the discovered locator",
      candidateValues.some((candidate) => "value" in candidate && candidate.value === "login.signIn"),
      JSON.stringify(candidateValues),
    );

    // -- Recompile + re-run: the test is GREEN after applying ---------------
    console.log("[7/9] Recompiling with the repaired element + re-running…");
    const recompilation = await compileProject({
      projectName: "Phase 9 Acceptance",
      outputDir: projectDir,
      baseUrl: referenceUrl,
      tests: [loginIr],
      elements: elementInputs(),
      policy: {
        enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
        ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
        forbidFragile: parsed.config.locatorPolicy.forbidFragile,
      },
      incremental: false,
    });
    check("suite recompiled", recompilation.ok);
    const healed = await runSuite({ projectDir, timeoutMs: 120_000 });
    check("test is GREEN after applying the repair", healed.outcome === "finished", healed.results.map((r) => `${r.testId}:${r.status}`).join(", "));

    // -- Revert: original candidates restored -------------------------------
    console.log("[8/9] Reverting the proposal (functional revert)…");
    const revert = await api("POST", `/api/projects/${project.id}/maintenance/proposals/${proposalId}/revert`);
    check("proposal reverted", revert.status === 200, String(revert.status));
    const revertedElement = elements.getByLogicalId(project.id, "login.submit")!;
    const revertedValues = revertedElement.candidates.map((located) => located.candidate);
    check(
      "original candidates restored after revert",
      revertedValues.some((candidate) => "value" in candidate && candidate.value === "login.submit") &&
        !revertedValues.some((candidate) => "value" in candidate && candidate.value === "login.signIn"),
      JSON.stringify(revertedValues),
    );

    // -- Functional failure is NEVER repaired -------------------------------
    console.log("[9/9] A functional failure produces NO repair proposal…");
    const functionalDiagnoses = await runMaintenanceJob({
      failures: [
        {
          testId: "AUTH-LOC",
          error: "expect(locator).toContainText: assertion failed — expected '/dashboard' but the app stayed on '/login'",
        },
      ],
    });
    check("functional failure diagnosed", functionalDiagnoses[0]?.["category"] === "functional_regression", String(functionalDiagnoses[0]?.["category"]));
    check("functional failure is NOT repairable", functionalDiagnoses[0]?.["repairable"] === false);
    check("NO proposal created for a functional failure", functionalDiagnoses[0]?.["proposalId"] === null || functionalDiagnoses[0]?.["proposalId"] === undefined);

    succeeded = true;
    console.log("\nPHASE 9 ACCEPTANCE: PASS ✅");
    console.log("  - Controlled locator change → correct diagnosis + approvable proposal.");
    console.log("  - Apply → test green; revert → original candidates restored.");
    console.log("  - Functional failure never repaired (no proposal, assertions untouched).");
  } finally {
    // Always restore the reference-app source AND rebuild (dist back to healthy).
    if (readFileSync(loginPagePath, "utf8") !== originalLoginPage) {
      writeFileSync(loginPagePath, originalLoginPage);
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
    console.error(`\nPHASE 9 ACCEPTANCE: FAIL ❌ (${failures} failed check(s))`);
    process.exitCode = 1;
  }
  // Explicit exit: keep-alive sockets must not outlive the checks.
  process.exit(process.exitCode ?? 0);
}

main().catch((error: unknown) => {
  console.error("\nPHASE 9 ACCEPTANCE: FAIL");
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
