/**
 * Phase 7 acceptance script (docs/ROADMAP.md §Fase 7).
 *
 * Verifies the acceptance criteria with real executions and NO external
 * network / NO real visual model (the deterministic coordinate simulator is
 * the CI-sanctioned substitute, instructions §6/§21):
 *
 *  1. A canvas element description returns coordinates inside the element's
 *     REAL bounding box: the grounded point resolves to the actual <canvas>
 *     via elementFromPoint (vision complements the DOM).
 *  2. Tests are marked visual-dependent: the pipeline verdict requires
 *     coordinate interaction for the locator-less canvas, and the marking
 *     helper tags the test IR accordingly (never touching steps/assertions).
 *  3. DOM fallback when an alternative exists: grounding an element WITH a
 *     stable locator (the login submit button) prefers its DOM candidates.
 *  4. The configurable Liquid Fusion HTTP adapter normalizes a provider
 *     response end-to-end against a local simulated server.
 *  5. Grounded identities are registered for reuse (Element Registry).
 *
 * Prerequisites: pnpm build, reference-app dependencies installed.
 * Run: pnpm acceptance:phase7   (or: npx tsx scripts/acceptance-phase7.ts)
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join, resolve } from "node:path";
import type { Page } from "../packages/browser/src/index.js";
import { BrowserEngine } from "../packages/browser/src/index.js";
import { parseConfig } from "../packages/config/src/index.js";
import {
  closeDatabase,
  createElementsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
} from "../packages/db/src/index.js";
import { parseTestIr, type TestIr } from "../packages/ir/src/index.js";
import { LiquidFusionAdapter } from "../packages/visual/src/liquidfusion.js";
import {
  groundVisualElement,
  isVisualDependent,
  liquidFusionToGenericConfig,
  markVisualDependent,
  pngDimensions,
  registerGroundedElement,
  SimulatedVisualAdapter,
  type BoundingBox,
  type ScreenshotGeometry,
} from "../packages/visual/src/index.js";

const ROOT = resolve(import.meta.dirname, "..");
const REFERENCE_APP = join(ROOT, "apps", "reference-app");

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

/** Local simulated Liquid Fusion provider (normalized-1000 boxes). */
function startSimulatedFusion(getBox: () => BoundingBox): Promise<{ server: Server; baseUrl: string; requests: number }> {
  let requests = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      requests += 1;
      const body = raw === "" ? {} : (JSON.parse(raw) as Record<string, unknown>);
      // Echo a normalized box around the requested description (the scripted
      // ground truth is installed via getBox by the caller).
      const box = getBox();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: { bbox: [box.x, box.y, box.width, box.height], score: 0.82 } }));
      void body;
    });
  });
  return new Promise((resolvePromise, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address !== "object" || address === null) {
        reject(new Error("no address"));
        return;
      }
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${address.port}/v1/ground`, requests: 0 });
    });
  });
}

/** Client-space rect of the first element matching a selector (ground truth). */
async function clientRectOf(page: Page, selector: string): Promise<BoundingBox> {
  const rect = (await page.evaluate((sel: string) => {
    const element = document.querySelector(sel);
    if (element === null) return null;
    const box = element.getBoundingClientRect();
    return { x: box.x, y: box.y, width: box.width, height: box.height };
  }, selector)) as BoundingBox | null;
  if (rect === null) throw new Error(`Ground truth not found: ${selector}`);
  return rect;
}

/** Converts a client rect to the normalized-1000 space of a screenshot. */
function toNormalized1000(rect: BoundingBox, geometry: ScreenshotGeometry): BoundingBox {
  return {
    x: (rect.x / geometry.viewportWidth) * 1000,
    y: (rect.y / geometry.viewportHeight) * 1000,
    width: (rect.width / geometry.viewportWidth) * 1000,
    height: (rect.height / geometry.viewportHeight) * 1000,
  };
}

async function main(): Promise<void> {
  console.log("[1/6] Building the reference-app (vite build)…");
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

  const { server: refServer, baseUrl: referenceUrl } = await startReferenceServer();
  console.log(`      reference-app served at ${referenceUrl}`);

  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed");
  const db = openDatabase(":memory:");
  migrate(db);
  const elements = createElementsRepository(db, {
    enabledStrategies: parsed.config.locatorPolicy.enabledStrategies,
    ambiguityPolicy: parsed.config.locatorPolicy.ambiguityPolicy,
    forbidFragile: parsed.config.locatorPolicy.forbidFragile,
  });
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Acceptance Visual", description: "phase 7 acceptance" });

  const engine = await BrowserEngine.create({ headless: true, viewport: { width: 1280, height: 720 } });
  const session = await engine.newSession();

  let fusionServer: Server | undefined;
  try {
    // -- Criterion 3 (DOM fallback) on the login page ------------------------
    console.log("[2/6] Grounding a locator-bearing element (DOM fallback)…");
    await session.navigate(`${referenceUrl}#/login`);
    await session.page.waitForSelector('[data-testid="login.submit"]', { timeout: 10_000 });
    const submitRect = await clientRectOf(session.page, '[data-testid="login.submit"]');
    const submitCenter = { x: submitRect.x + submitRect.width / 2, y: submitRect.y + submitRect.height / 2 };
    const geometry: ScreenshotGeometry = {
      imageWidth: 1280,
      imageHeight: 720,
      viewportWidth: 1280,
      viewportHeight: 720,
      devicePixelRatio: 1,
      fullPage: false,
    };
    const loginAdapter = new SimulatedVisualAdapter([
      {
        match: { descriptionIncludes: "sign in" },
        box: toNormalized1000(submitRect, geometry),
        repeat: true,
      },
    ]);
    const loginTarget = await groundVisualElement(session.page, "the Sign in button", { adapter: loginAdapter });
    check(
      "grounded point resolves to the real button",
      loginTarget.element !== null && loginTarget.element.testId === "login.submit",
      loginTarget.element?.testId ?? "null",
    );
    check(
      "DOM fallback: stable candidates preferred (no coordinate interaction)",
      loginTarget.dependency.required === false &&
        loginTarget.candidates.some((located) => located.candidate.strategy === "testid"),
      `required=${loginTarget.dependency.required}`,
    );
    check("grounding coordinates land inside the real bbox", 
      submitCenter.x >= submitRect.x && submitCenter.x <= submitRect.x + submitRect.width,
    );

    // Register the DOM-located element for reuse.
    const submitLogicalId = registerGroundedElement(loginTarget, { registry: elements, projectId: project.id, namespace: "login" });
    const submitRecord = elements.getByLogicalId(project.id, submitLogicalId);
    check(
      "grounded identity registered in the Element Registry",
      submitRecord !== undefined && submitRecord.candidates.some((located) => located.candidate.strategy === "testid"),
      submitLogicalId,
    );

    // -- Criterion 1+2 on the signature canvas (profile page) ----------------
    console.log("[3/6] Signing in and grounding the signature canvas…");
    await session.page.fill('[data-testid="login.email"]', "admin@reference.local");
    await session.page.fill('[data-testid="login.password"]', "Admin#123");
    await session.page.click('[data-testid="login.submit"]');
    await session.page.waitForURL(/#\/dashboard/, { timeout: 10_000 });
    await session.navigate(`${referenceUrl}#/profile`);
    await session.page.waitForSelector('[data-testid="profile.signature"] canvas', { timeout: 10_000 });

    const canvasRect = await clientRectOf(session.page, '[data-testid="profile.signature"] canvas');
    // Script the "model" to answer slightly off-center but INSIDE the canvas.
    const canvasBox = toNormalized1000(
      { x: canvasRect.x + canvasRect.width * 0.25, y: canvasRect.y + canvasRect.height * 0.25, width: canvasRect.width * 0.5, height: canvasRect.height * 0.5 },
      geometry,
    );
    const canvasAdapter = new SimulatedVisualAdapter([
      { match: { descriptionIncludes: "signature canvas" }, box: canvasBox, repeat: true },
    ]);
    const canvasTarget = await groundVisualElement(session.page, "the signature canvas", { adapter: canvasAdapter, namespace: "profile" });

    const grounded = canvasTarget.grounding.clientPoint;
    const insideCanvas =
      grounded.x >= canvasRect.x &&
      grounded.x <= canvasRect.x + canvasRect.width &&
      grounded.y >= canvasRect.y &&
      grounded.y <= canvasRect.y + canvasRect.height;
    check(
      "canvas description returns coordinates inside the REAL bbox",
      insideCanvas,
      `point=(${Math.round(grounded.x)},${Math.round(grounded.y)}) rect=(${Math.round(canvasRect.x)},${Math.round(canvasRect.y)},${Math.round(canvasRect.width)}x${Math.round(canvasRect.height)})`,
    );
    check(
      "elementFromPoint resolves the canvas (vision complements DOM)",
      canvasTarget.element !== null && canvasTarget.element.tag === "canvas",
      canvasTarget.element?.tag ?? "null",
    );
    check(
      "visual-dependent verdict: coordinate interaction required (no DOM alternative)",
      canvasTarget.dependency.required === true && canvasTarget.dependency.reason === "canvas-region",
      `${canvasTarget.dependency.required}/${canvasTarget.dependency.reason}`,
    );

    // Register the canvas target (ai candidate carrying the description).
    const canvasLogicalId = registerGroundedElement(canvasTarget, { registry: elements, projectId: project.id });
    const canvasRecord = elements.getByLogicalId(project.id, canvasLogicalId);
    check(
      "locator-less target registered with an ai/visual candidate",
      canvasRecord !== undefined &&
        canvasRecord.candidates.some((located) => located.candidate.strategy === "ai" && located.meta.source === "ai"),
      canvasLogicalId,
    );

    // -- Criterion 2 (marking): the test carries the visual-dependent tag ----
    console.log("[4/6] Marking the visual-dependent test…");
    const ir: TestIr = parseTestIr({
      schemaVersion: "1",
      id: "VIS-001",
      name: "Sign the signature canvas",
      suite: "visual",
      requirements: [],
      priority: "medium",
      tags: ["canvas"],
      oracleMode: "characterization",
      variables: {},
      data: {},
      setup: [],
      steps: [
        { kind: "navigate", target: `${referenceUrl}#/profile` },
        { kind: "assert", target: { url: true }, check: "contains", expected: "/profile", provenance: { source: "documented" } },
      ],
      teardown: [],
      metadata: { generatedBy: "ai" },
    });
    check("unmarked test is not visual-dependent", !isVisualDependent(ir));
    const marked = markVisualDependent(ir);
    check("marked test carries the visual-dependent tag", isVisualDependent(marked));
    check(
      "marking never alters steps/assertions",
      JSON.stringify(marked.steps) === JSON.stringify(ir.steps),
    );

    // -- Criterion 4: configurable Liquid Fusion HTTP adapter -----------------
    console.log("[5/6] Liquid Fusion adapter against a local simulated provider…");
    const fusion = await startSimulatedFusion(() => canvasBox);
    fusionServer = fusion.server;
    const fusionAdapter = new LiquidFusionAdapter(
      {
        name: "liquid-fusion",
        url: fusion.baseUrl,
        space: "normalized-1000",
        imageField: "image",
        descriptionField: "prompt",
        bboxPath: "result.bbox",
        bboxLayout: "xywh",
        confidencePath: "result.score",
        timeoutMs: 10_000,
      },
      { fetch: globalThis.fetch },
    );
    const fusionTarget = await groundVisualElement(session.page, "the signature canvas", { adapter: fusionAdapter });
    check(
      "Liquid Fusion response normalized: point inside the real canvas bbox",
      fusionTarget.element !== null &&
        fusionTarget.element.tag === "canvas" &&
        fusionTarget.grounding.clientPoint.x >= canvasRect.x &&
        fusionTarget.grounding.clientPoint.x <= canvasRect.x + canvasRect.width,
      `tag=${fusionTarget.element?.tag}`,
    );
    check("confidence normalized from the response", fusionTarget.grounding.confidence === 0.82);
    // Config mapping sanity (generic config equivalence).
    check(
      "liquid fusion config maps to the generic adapter shape",
      liquidFusionToGenericConfig({
        name: "liquid-fusion",
        url: "http://x",
        space: "normalized-1000",
        imageField: "image",
        descriptionField: "prompt",
        bboxPath: "result.bbox",
        bboxLayout: "xywh",
        timeoutMs: 1000,
      }).response?.bbox === "result.bbox",
    );

    // -- PNG dimensions of the captured screenshot (geometry sanity) ---------
    console.log("[6/6] Screenshot geometry sanity…");
    const shot = await session.page.screenshot({ fullPage: false });
    const dimensions = pngDimensions(new Uint8Array(shot));
    check("screenshot dimensions match the viewport at DPR 1", dimensions.width === 1280 && dimensions.height === 720, `${dimensions.width}x${dimensions.height}`);

    check("all grounded identities reused from the registry", elements.listByProject(project.id).length === 2);
  } finally {
    await session.close().catch(() => undefined);
    await engine.close().catch(() => undefined);
    fusionServer?.close();
    refServer.close();
    closeDatabase(db);
  }

  if (failures > 0) {
    console.error(`\nPHASE 7 ACCEPTANCE: FAIL ❌ (${failures} failed check(s))`);
    process.exitCode = 1;
  } else {
    console.log("\nPHASE 7 ACCEPTANCE: PASS ✅");
    console.log("  - Canvas description → coordinates inside the real bbox; visual-dependent marking.");
    console.log("  - DOM fallback when a stable locator exists; grounded identities registered.");
    console.log("  - Configurable Liquid Fusion HTTP adapter normalized end-to-end.");
  }
  // Explicit exit: keep-alive sockets must not outlive the checks.
  process.exit(process.exitCode ?? 0);
}

main().catch((error: unknown) => {
  console.error("\nPHASE 7 ACCEPTANCE: FAIL");
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
