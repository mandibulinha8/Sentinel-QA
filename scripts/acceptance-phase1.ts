/**
 * Phase 1 acceptance script (docs/ROADMAP.md §Fase 1).
 *
 * Verifies, end to end and without mocks:
 *  1. The reference-app builds and is served.
 *  2. Hand-written Test IR (scripts/acceptance-ir.ts) compiles to a standalone
 *     Playwright project via the deterministic compiler.
 *  3. The generated project installs and typechecks (tsc --noEmit).
 *  4. `playwright test` runs against the served app (real Chromium).
 *  5. Results are ingested into SQLite (test_runs/test_results) and every
 *     test passes.
 *
 * Run: pnpm acceptance:phase1   (or: npx tsx scripts/acceptance-phase1.ts)
 */

import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileProject } from "../packages/compiler/src/index.js";
import { createTestRunsRepository, migrate, openDatabase } from "../packages/db/src/index.js";
import { runSuite } from "../packages/runner/src/index.js";
import { ACCEPTANCE_ELEMENTS, ACCEPTANCE_TESTS } from "./acceptance-ir.js";

const ROOT = resolve(import.meta.dirname, "..");
const REFERENCE_APP = join(ROOT, "apps", "reference-app");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".map": "application/json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function startStaticServer(rootDir: string): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === "/") pathname = "/index.html";
      const filePath = join(rootDir, pathname);
      if (!filePath.startsWith(rootDir) || !existsSync(filePath)) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found");
        return;
      }
      const extension = pathname.slice(pathname.lastIndexOf("."));
      res.writeHead(200, { "content-type": MIME[extension] ?? "application/octet-stream" });
      res.end(readFileSync(filePath));
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("Unexpected server address"));
        return;
      }
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

function fail(message: string): never {
  throw new Error(message);
}

async function main(): Promise<void> {
  console.log("[1/6] Building reference-app (vite build)…");
  const viteBin = join(REFERENCE_APP, "node_modules", "vite", "bin", "vite.js");
  if (!existsSync(viteBin)) fail("reference-app dependencies missing — run pnpm install");
  const build = spawnSync(process.execPath, [viteBin, "build"], { cwd: REFERENCE_APP, stdio: "inherit" });
  if (build.status !== 0) fail("reference-app build failed");

  console.log("[2/6] Serving built app on an ephemeral port…");
  const { server, baseUrl } = await startStaticServer(join(REFERENCE_APP, "dist"));
  console.log(`      ${baseUrl}`);

  const projectDir = mkdtempSync(join(tmpdir(), "sentinelqa-acceptance-"));
  let succeeded = false;
  try {
    console.log("[3/6] Compiling hand-written IR into a standalone Playwright project…");
    const compiled = await compileProject({
      projectName: "Reference App Acceptance",
      outputDir: projectDir,
      baseUrl,
      tests: [...ACCEPTANCE_TESTS],
      elements: [...ACCEPTANCE_ELEMENTS],
    });
    if (!compiled.ok) {
      for (const diagnostic of compiled.diagnostics) console.error(`  [${diagnostic.severity}] ${diagnostic.message}`);
      fail("compilation reported errors");
    }
    console.log(`      compiled: ${compiled.compiledTests.join(", ")}`);
    console.log(`      files written: ${compiled.writtenFiles.length}`);

    console.log("[4/6] Installing generated project dependencies (npm)…");
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
      cwd: projectDir,
      stdio: "inherit",
      shell: true,
    });
    if (install.status !== 0) fail("npm install in the generated project failed");

    console.log("[5/6] Typechecking the generated project (tsc --noEmit)…");
    const tsc = spawnSync(process.execPath, [join(projectDir, "node_modules", "typescript", "bin", "tsc"), "--noEmit"], {
      cwd: projectDir,
      stdio: "inherit",
    });
    if (tsc.status !== 0) fail("generated project typecheck failed");

    console.log("[6/6] Running the Playwright suite against the reference-app…");
    const db = openDatabase();
    migrate(db);
    const repository = createTestRunsRepository(db);
    const run = await runSuite({ projectDir, repository, timeoutMs: 240_000 });

    console.log(`      outcome=${run.outcome} exit=${run.exitCode ?? "null"} results=${run.results.length}`);
    for (const result of run.results) {
      const duration = result.durationMs === null ? "?" : `${result.durationMs}ms`;
      console.log(`      - [${result.status}] ${result.testId ?? "?"} ${result.title} (${duration})`);
      if (result.error !== null) console.log(`        error: ${result.error.split("\n")[0]}`);
    }

    if (run.outcome !== "finished") fail(`playwright run did not finish cleanly (outcome=${run.outcome})`);
    if (run.results.length !== ACCEPTANCE_TESTS.length) {
      fail(`expected ${ACCEPTANCE_TESTS.length} results, got ${run.results.length}`);
    }
    const notPassed = run.results.filter((result) => result.status !== "passed");
    if (notPassed.length > 0) fail(`${notPassed.length} test(s) did not pass`);

    // Persistence verification (real SQLite, not mocks).
    const storedRun = repository.getRun(run.runId ?? "");
    if (storedRun === undefined || storedRun.status !== "finished") fail("run was not persisted correctly");
    const storedResults = repository.listResults(run.runId ?? "");
    if (storedResults.length !== ACCEPTANCE_TESTS.length) fail("results were not fully persisted");
    if (storedResults.some((result) => result.testId === null)) fail("a persisted result lost its test id");

    db.close();
    succeeded = true;
    console.log("\nPHASE 1 ACCEPTANCE: PASS ✅");
    console.log(`  - ${ACCEPTANCE_TESTS.length} tests compiled from hand-written IR, executed, persisted and green.`);
  } finally {
    server.close();
    if (succeeded) {
      rmSync(projectDir, { recursive: true, force: true });
    } else {
      console.error(`\nGenerated project kept for inspection: ${projectDir}`);
    }
  }
}

main().catch((error: unknown) => {
  console.error("\nPHASE 1 ACCEPTANCE: FAIL ❌");
  console.error(error);
  process.exitCode = 1;
});