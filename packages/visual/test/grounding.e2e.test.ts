import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserEngine } from "@sentinelqa/browser";
import { elementAtPoint } from "../src/dom.js";
import { groundVisualElement } from "../src/ground.js";
import { SimulatedVisualAdapter } from "../src/simulated.js";

/**
 * Visual grounding e2e (gated): real Chromium against a fixture page with a
 * button, a locator-less canvas and a same-origin iframe.
 *
 *   SENTINELQA_E2E=1 pnpm vitest run packages/visual
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const INNER_FIXTURE = `<!doctype html>
<html>
  <body>
    <button type="button" data-testid="inner.button" style="margin: 40px;">Inner target</button>
  </body>
</html>`;

const FIXTURE = `<!doctype html>
<html>
  <body style="margin: 0;">
    <button type="button" data-testid="target.button" style="position: absolute; left: 100px; top: 100px; width: 200px; height: 60px;">
      Target
    </button>
    <canvas style="position: absolute; left: 400px; top: 300px; width: 320px; height: 160px;"></canvas>
    <iframe title="inner" src="/inner.html" style="position: absolute; left: 50px; top: 500px; width: 400px; height: 200px; border: 0;"></iframe>
  </body>
</html>`;

describeMaybe("visual grounding (e2e)", () => {
  let server: Server;
  let baseUrl = "";
  let engine: BrowserEngine;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? "/";
      if (url.startsWith("/inner")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(INNER_FIXTURE);
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FIXTURE);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    // Explicit viewport: the simulated grounding boxes are computed against it.
    engine = await BrowserEngine.create({ headless: true, viewport: { width: 1280, height: 720 } });
  });

  afterAll(async () => {
    await engine?.close().catch(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("finds the DOM element at a grounded point (button with testid)", async () => {
    const session = await engine.newSession();
    await session.navigate(`${baseUrl}/`);
    // Button at left:100 top:100 size 200x60 → center ≈ (200, 130).
    const element = await elementAtPoint(session.page, { x: 200, y: 130 });
    expect(element).not.toBeNull();
    expect(element!.tag).toBe("button");
    expect(element!.testId).toBe("target.button");
    expect(element!.inIframe).toBe(false);
    await session.close();
  });

  it("finds a locator-less canvas element", async () => {
    const session = await engine.newSession();
    await session.navigate(`${baseUrl}/`);
    // Canvas at left:400 top:300 size 320x160 → center ≈ (560, 380).
    const element = await elementAtPoint(session.page, { x: 560, y: 380 });
    expect(element).not.toBeNull();
    expect(element!.tag).toBe("canvas");
    expect(element!.testId).toBeNull();
    await session.close();
  });

  it("walks through same-origin iframes with offsets", async () => {
    const session = await engine.newSession();
    await session.navigate(`${baseUrl}/`);
    // Iframe at left:50 top:500 size 400x200. Inner button at margin 40px
    // (plus default body margin 8px) inside the frame → inner client position
    // ≈ (50 + 48, 500 + 48). Ground slightly inside the button.
    const element = await elementAtPoint(session.page, { x: 110, y: 555 });
    expect(element).not.toBeNull();
    expect(element!.tag).toBe("button");
    expect(element!.testId).toBe("inner.button");
    expect(element!.inIframe).toBe(true);
    // The client box must account for the iframe offset (x >= 50).
    expect(element!.box.x).toBeGreaterThanOrEqual(50);
    await session.close();
  });

  it("marks canvas targets as visual-dependent (no DOM alternative)", async () => {
    const session = await engine.newSession();
    await session.navigate(`${baseUrl}/`);
    const adapter = new SimulatedVisualAdapter([
      // Canvas center (560, 380) in a 1280x720 viewport → normalized-1000.
      {
        match: { descriptionIncludes: "canvas" },
        box: { x: (400 / 1280) * 1000, y: (300 / 720) * 1000, width: (320 / 1280) * 1000, height: (160 / 720) * 1000 },
        repeat: true,
      },
    ]);
    const target = await groundVisualElement(session.page, "the drawing canvas", { adapter, namespace: "profile" });
    expect(target.element).not.toBeNull();
    expect(target.element!.tag).toBe("canvas");
    expect(target.dependency.required).toBe(true);
    expect(target.dependency.reason).toBe("canvas-region");
    expect(target.candidates).toHaveLength(0);
    await session.close();
  });

  it("prefers DOM when the grounded element has stable candidates", async () => {
    const session = await engine.newSession();
    await session.navigate(`${baseUrl}/`);
    const adapter = new SimulatedVisualAdapter([
      // Button center (200, 130) in a 1280x720 viewport → normalized-1000.
      {
        match: { descriptionIncludes: "target" },
        box: { x: (100 / 1280) * 1000, y: (100 / 720) * 1000, width: (200 / 1280) * 1000, height: (60 / 720) * 1000 },
        repeat: true,
      },
    ]);
    const target = await groundVisualElement(session.page, "the target button", { adapter });
    expect(target.element).not.toBeNull();
    expect(target.element!.testId).toBe("target.button");
    expect(target.dependency.required).toBe(false);
    expect(target.candidates.length).toBeGreaterThan(0);
    expect(target.candidates[0]!.candidate.strategy).toBe("testid");
    expect(target.candidates[0]!.meta.source).toBe("ai");
    expect(target.logicalId).toBe("target.button");
    await session.close();
  });
});
