import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BrowserEngine } from "@sentinelqa/browser";
import { testIrSchema } from "@sentinelqa/ir";
import { RecorderSession } from "./session.js";
import { convertRecording } from "./convert.js";

/**
 * Recorder session end-to-end test: a real Chromium session records a human
 * logging into a local fixture app (fill email/password, submit) and the
 * resulting recording is converted to a schema-valid Test IR.
 *
 * Gated like the other browser tests:
 *   SENTINELQA_E2E=1 pnpm vitest run packages/recorder
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const LOGIN_PAGE = `<!doctype html>
<html>
  <head><title>Login</title></head>
  <body>
    <h1>Sign in</h1>
    <form action="/dashboard" method="get" data-testid="login.form">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" data-testid="login.email" required />
      <label for="pass">Password</label>
      <input id="pass" name="pass" type="password" data-testid="login.pass" required />
      <button type="submit" data-testid="login.submit">Sign in</button>
    </form>
  </body>
</html>`;

const DASHBOARD_PAGE = `<!doctype html>
<html>
  <head><title>Dashboard</title></head>
  <body>
    <h1>Dashboard</h1>
    <p data-testid="dashboard.welcome">Welcome back</p>
    <button data-testid="dashboard.logout">Logout</button>
  </body>
</html>`;

describeMaybe("recorder session (e2e)", () => {
  let server: Server;
  let baseUrl = "";
  let engine: BrowserEngine;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/dashboard") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(DASHBOARD_PAGE);
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(LOGIN_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    baseUrl = `http://127.0.0.1:${address.port}`;
    engine = await BrowserEngine.create({ headless: true });
  });

  afterAll(async () => {
    await engine?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("records a login flow and converts it to a valid Test IR", async () => {
    const recorder = await RecorderSession.create(engine, {
      projectId: "proj_rec",
      startUrl: `${baseUrl}/login`,
      namespace: "login",
    });

    // A human fills the form and submits it.
    await recorder.page.locator('[data-testid="login.email"]').fill("qa@sentinel.dev");
    await recorder.page.locator('[data-testid="login.pass"]').fill("s3cret");
    await recorder.page.locator('[data-testid="login.submit"]').click();
    await recorder.page.waitForLoadState("load");

    const recording = await recorder.stop();

    // The recording saw the login page and the dashboard it navigated to.
    expect(recording.startUrl).toBe(`${baseUrl}/login`);
    expect(recording.pages.some((p) => p.includes("/dashboard"))).toBe(true);

    // High-level actions: navigate, two fills, a click, and the navigation.
    const kinds = recording.actions.map((a) => a.kind);
    expect(kinds).toContain("fill");
    expect(kinds).toContain("click");
    expect(kinds).toContain("navigate");

    // Fills carry the typed values and identified targets with logical ids.
    const fills = recording.actions.filter((a) => a.kind === "fill");
    const emailFill = fills.find((f) => f.kind === "fill" && f.target.logicalId.includes("email"));
    expect(emailFill).toBeDefined();
    expect((emailFill as Extract<(typeof recording.actions)[number], { kind: "fill" }>).value).toBe("qa@sentinel.dev");

    // Convert to Test IR: schema-valid, recorder-generated, characterization.
    const result = convertRecording({
      testId: "REC-E2E-001",
      testName: "Recorded login",
      suite: "recorded",
      recording,
    });
    expect(() => testIrSchema.parse(result.test)).not.toThrow();
    expect(result.test.metadata.generatedBy).toBe("recorder");
    expect(result.test.metadata.recordingId).toBe(recording.recordingId);
    expect(result.test.oracleMode).toBe("characterization");

    // The dashboard was reached, so an observed URL assertion exists.
    const assertion = result.test.steps.find((s) => s.kind === "assert");
    expect(assertion).toBeDefined();
  });

  it("coalesces repeated keystrokes into a single fill action", async () => {
    const recorder = await RecorderSession.create(engine, {
      projectId: "proj_rec",
      startUrl: `${baseUrl}/login`,
    });

    // Type character-by-character (each keystroke is an input event).
    await recorder.page.locator('[data-testid="login.email"]').click();
    for (const ch of "typed@example.com") {
      await recorder.page.keyboard.type(ch);
    }
    // Move focus elsewhere to flush the pending fill.
    await recorder.page.locator('[data-testid="login.pass"]').click();
    await recorder.page.keyboard.type("x");

    const recording = await recorder.stop();
    const emailFills = recording.actions.filter(
      (a) => a.kind === "fill" && a.target.logicalId.includes("email"),
    );
    // Exactly one coalesced fill for the whole email field, not one per keystroke.
    expect(emailFills).toHaveLength(1);
    expect((emailFills[0] as Extract<(typeof recording.actions)[number], { kind: "fill" }>).value).toBe("typed@example.com");
  });
});
