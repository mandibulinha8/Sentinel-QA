/**
 * Phase 10 performance benchmark (instructions §18): the regression suite must
 * keep performance comparable to an equivalent conventional Playwright suite.
 *
 * SentinelQA compiles Test IR into a STANDALONE native Playwright project — the
 * runtime IS Playwright, so the platform adds no execution overhead. This
 * benchmark proves it empirically: the same login flow is expressed (a) as Test
 * IR compiled by the platform and (b) as a hand-written Playwright suite, both
 * executed against the same served reference-app with the same browser/engine,
 * and their wall-clock times are compared.
 *
 * Run: npx tsx scripts/benchmark-performance.ts
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { compileProject } from "../packages/compiler/src/index.js";
import { parseConfig } from "../packages/config/src/index.js";
import { runSuite } from "../packages/runner/src/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const REFERENCE_APP = join(ROOT, "apps", "reference-app");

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
  const build = spawnSync(process.execPath, [viteBin, "build"], { cwd: REFERENCE_APP, stdio: "pipe" });
  if (build.status !== 0) throw new Error("reference-app build failed");
}

/** Hand-written equivalent of the compiled suite (raw @playwright/test). */
function manualSpec(baseUrl: string): string {
  return `import { test, expect } from "@playwright/test";

const BASE = ${JSON.stringify(baseUrl)};

test("BENCH-M1 login form renders", async ({ page }) => {
  await page.goto(BASE + "#/login");
  await expect(page.getByTestId("login.submit")).toBeVisible();
});

test("BENCH-M2 valid login reaches dashboard", async ({ page }) => {
  await page.goto(BASE + "#/login");
  await page.getByTestId("login.email").fill("admin@reference.local");
  await page.getByTestId("login.password").fill("Admin#123");
  await page.getByTestId("login.submit").click();
  await page.waitForURL((url) => url.toString().includes("/dashboard"));
  expect(page.url()).toContain("/dashboard");
});

test("BENCH-M3 invalid credentials show an error", async ({ page }) => {
  await page.goto(BASE + "#/login");
  await page.getByTestId("login.email").fill("admin@reference.local");
  await page.getByTestId("login.password").fill("WrongPass#1");
  await page.getByTestId("login.submit").click();
  await expect(page.getByTestId("login.errorMessage")).toContainText("Invalid credentials");
});
`;
}

async function main(): Promise<void> {
  console.log("[benchmark] Building the reference-app…");
  buildReferenceApp();
  const { server: refServer, baseUrl } = await startReferenceServer();
  console.log(`[benchmark] reference-app served at ${baseUrl}`);

  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed");
  const policy = {
    enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
    ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
    forbidFragile: parsed.config.locatorPolicy.forbidFragile,
  };

  const projectDir = mkdtempSync(join(tmpdir(), "sentinelqa-bench-"));
  try {
    // -- Element registry (testid locators) ----------------------------------
    const elements = [
      { logicalId: "login.email", candidates: [{ candidate: { strategy: "testid", value: "login.email" }, meta: { rank: 0 } }] },
      { logicalId: "login.password", candidates: [{ candidate: { strategy: "testid", value: "login.password" }, meta: { rank: 0 } }] },
      { logicalId: "login.submit", candidates: [{ candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0 } }] },
      { logicalId: "login.errorMessage", candidates: [{ candidate: { strategy: "testid", value: "login.errorMessage" }, meta: { rank: 0 } }] },
    ];

    // -- Test IR (the SentinelQA-authored suite) -----------------------------
    const loginUrl = `${baseUrl}#/login`;
    const ir = (id: string, name: string, steps: unknown[]): Record<string, unknown> => ({
      schemaVersion: "1",
      id,
      name,
      suite: "bench",
      requirements: [],
      priority: "medium",
      tags: ["bench"],
      oracleMode: "requirement",
      variables: {},
      data: {},
      setup: [],
      steps,
      teardown: [],
      metadata: { generatedBy: "manual" },
    });
    const tests = [
      ir("BENCH-1", "Login form renders", [
        { kind: "navigate", target: loginUrl },
        { kind: "assert", target: { element: "login.submit" }, check: "visible", provenance: { source: "documented" } },
      ]),
      ir("BENCH-2", "Valid login reaches dashboard", [
        { kind: "navigate", target: loginUrl },
        { kind: "fill", element: "login.email", value: "admin@reference.local" },
        { kind: "fill", element: "login.password", value: "Admin#123" },
        { kind: "click", element: "login.submit" },
        { kind: "waitFor", url: "/dashboard", timeoutMs: 10_000 },
        { kind: "assert", target: { url: true }, check: "contains", expected: "/dashboard", provenance: { source: "documented" } },
      ]),
      ir("BENCH-3", "Invalid credentials show an error", [
        { kind: "navigate", target: loginUrl },
        { kind: "fill", element: "login.email", value: "admin@reference.local" },
        { kind: "fill", element: "login.password", value: "WrongPass#1" },
        { kind: "click", element: "login.submit" },
        {
          kind: "assert",
          target: { element: "login.errorMessage" },
          check: "contains",
          expected: "Invalid credentials",
          provenance: { source: "documented" },
        },
      ]),
    ];

    console.log("[benchmark] Compiling the IR suite (SentinelQA path)…");
    const compileStart = Date.now();
    const compiled = await compileProject({
      projectName: "Benchmark",
      outputDir: projectDir,
      baseUrl,
      tests,
      elements,
      policy,
    });
    const compileMs = Date.now() - compileStart;
    if (!compiled.ok) throw new Error(`compilation failed: ${compiled.diagnostics.map((d) => d.message).join("; ")}`);

    // Hand-written equivalent inside the same project (shared node_modules/browser).
    const manualDir = join(projectDir, "tests", "manual");
    mkdirSync(manualDir, { recursive: true });
    writeFileSync(join(manualDir, "manual.spec.ts"), manualSpec(baseUrl), "utf8");

    console.log("[benchmark] npm install (one-time, shared by both suites)…");
    const install = spawnSync("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"], {
      cwd: projectDir,
      stdio: "pipe",
      shell: true,
      timeout: 300_000,
    });
    if (install.status !== 0) throw new Error(`npm install failed: ${install.stderr?.toString().slice(0, 400)}`);

    // -- Measure both suites (best of two runs to dampen noise) --------------
    async function measure(suite: string): Promise<number> {
      let best = Number.POSITIVE_INFINITY;
      for (let attempt = 0; attempt < 2; attempt++) {
        const start = Date.now();
        const run = await runSuite({ projectDir, suite, timeoutMs: 120_000 });
        const elapsed = Date.now() - start;
        if (run.outcome !== "finished") throw new Error(`suite ${suite} did not finish: ${run.outcome}`);
        best = Math.min(best, elapsed);
      }
      return best;
    }

    console.log("[benchmark] Running the compiled suite (tests/bench)…");
    const compiledMs = await measure("tests/bench");
    console.log("[benchmark] Running the hand-written suite (tests/manual)…");
    const manualMs = await measure("tests/manual");

    const ratio = compiledMs / manualMs;
    console.log("");
    console.log("┌────────────────────────────┬───────────────┐");
    console.log("│ Metric                     │ Value         │");
    console.log("├────────────────────────────┼───────────────┤");
    console.log(`│ IR compilation             │ ${String(compileMs + "ms").padEnd(13)} │`);
    console.log(`│ Compiled suite (3 tests)   │ ${String(compiledMs + "ms").padEnd(13)} │`);
    console.log(`│ Hand-written suite (3)     │ ${String(manualMs + "ms").padEnd(13)} │`);
    console.log(`│ Ratio compiled/manual      │ ${ratio.toFixed(2).padEnd(13)} │`);
    console.log("└────────────────────────────┴───────────────┘");

    // Comparable performance: the compiled suite runs within 2x of the
    // hand-written equivalent (both are native Playwright; the platform adds no
    // runtime overhead — only the one-time, incremental compilation above).
    if (ratio < 2) {
      console.log("\nBENCHMARK: PASS ✅ — suite performance comparable to equivalent manual Playwright.");
    } else {
      console.error(`\nBENCHMARK: FAIL ❌ — compiled/manual ratio ${ratio.toFixed(2)} ≥ 2 (not comparable).`);
      process.exitCode = 1;
    }
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
    refServer.close();
  }
  process.exit(process.exitCode ?? 0);
}

main().catch((error: unknown) => {
  console.error("BENCHMARK: FAIL");
  console.error(error);
  process.exit(1);
});
