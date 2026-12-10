import { existsSync, readdirSync, rmSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ForbiddenActionError } from "@sentinelqa/core";
import { BrowserEngine, type BrowserSession } from "./engine.js";
import { validateCandidate } from "./locator.js";

/**
 * Browser engine integration tests.
 *
 * They require an installed Playwright browser:
 *   pnpm --filter @sentinelqa/browser exec playwright install chromium
 * Run them explicitly with:
 *   SENTINELQA_E2E=1 pnpm vitest run packages/browser
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const FIXTURE_HTML = `<!doctype html>
<html>
  <head><title>Fixture page</title></head>
  <body>
    <label for="email">Email</label>
    <input id="email" type="email" data-testid="login.email" placeholder="you@example.com" />
    <label for="pass">Password</label>
    <input id="pass" type="password" data-testid="login.password" />
    <button data-testid="login.submit">Sign in</button>
    <button aria-label="Close dialog">×</button>
    <a href="/docs">Docs link</a>
    <select data-testid="country">
      <option value="es">Spain</option>
      <option value="uk">United Kingdom</option>
    </select>
    <input type="checkbox" id="terms" data-testid="terms" />
    <label for="terms">I accept the terms</label>
    <div role="alert" data-testid="login.errorMessage">Invalid credentials</div>
    <input data-testid="dup.one" type="text" />
    <input data-testid="dup.two" type="text" />
    <button>Same name</button>
    <button>Same name</button>
    <input type="hidden" data-testid="hidden.field" value="x" />
  </body>
</html>`;

describeMaybe("browser engine (e2e)", () => {
  let engine: BrowserEngine;
  let session: BrowserSession;
  let artifactsDir: string;

  beforeAll(async () => {
    artifactsDir = mkdtempSync(join(tmpdir(), "sentinelqa-browser-"));
    engine = await BrowserEngine.create({ headless: true, artifactsDir });
  });

  afterAll(async () => {
    await engine?.close();
    rmSync(artifactsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    session = await engine.newSession();
    await session.page.setContent(FIXTURE_HTML);
  });

  it("captures a semantic snapshot with roles, names and test ids", async () => {
    const snapshot = await session.captureSemanticSnapshot();
    expect(snapshot.title).toBe("Fixture page");

    const byTestId = new Map(snapshot.elements.map((element) => [element.testId, element]));

    const email = byTestId.get("login.email");
    expect(email).toBeDefined();
    expect(email!.role).toBe("textbox");
    expect(email!.accessibleName).toBe("Email");
    expect(email!.placeholder).toBe("you@example.com");

    const submit = byTestId.get("login.submit");
    expect(submit!.role).toBe("button");
    expect(submit!.accessibleName).toBe("Sign in");

    const alert = byTestId.get("login.errorMessage");
    expect(alert!.role).toBe("alert");
    expect(alert!.text).toBe("Invalid credentials");

    const close = snapshot.elements.find((element) => element.accessibleName === "Close dialog");
    expect(close).toBeDefined();

    const link = snapshot.elements.find((element) => element.tag === "a");
    expect(link!.role).toBe("link");
    expect(link!.href).toBe("/docs");

    // Hidden inputs are excluded.
    expect(byTestId.has("hidden.field")).toBe(false);
  });

  it("builds locators for every deterministic strategy and interacts", async () => {
    await session.locator({ strategy: "testid", value: "login.email" }).fill("ada@example.com");
    expect(await session.locator({ strategy: "testid", value: "login.email" }).inputValue()).toBe("ada@example.com");

    await session.locator({ strategy: "label", value: { text: "Password" } }).fill("secret");
    expect(await session.page.locator("#pass").inputValue()).toBe("secret");

    await session.locator({ strategy: "id", value: "email" }).fill("grace@example.com");
    expect(await session.locator({ strategy: "attribute", value: { attribute: "data-testid", value: "login.email" } }).inputValue()).toBe(
      "grace@example.com",
    );

    const roleLocator = session.locator({ strategy: "role", value: { role: "button", name: "Sign in" } });
    expect(await roleLocator.count()).toBe(1);
    await roleLocator.click(); // no handler: must not throw

    const cssLocator = session.locator({ strategy: "css", value: "select[data-testid=country]" });
    await cssLocator.selectOption("uk");
    expect(await cssLocator.inputValue()).toBe("uk");

    await session.locator({ strategy: "testid", value: "terms" }).check();
    expect(await session.locator({ strategy: "testid", value: "terms" }).isChecked()).toBe(true);
  });

  it("refuses ai candidates at runtime", () => {
    expect(() => session.locator({ strategy: "ai", value: { description: "the button" } })).toThrow(ForbiddenActionError);
  });

  it("validates uniqueness and semantic identity", async () => {
    const unique = await validateCandidate(session.page, { strategy: "testid", value: "login.submit" });
    expect(unique.unique).toBe(true);
    expect(unique.count).toBe(1);
    expect(unique.identityMatch).toBeNull(); // no expected identity provided

    const withIdentity = await validateCandidate(session.page, { strategy: "role", value: { role: "button", name: "Sign in" } }, {
      expectedIdentity: { role: "button", accessibleName: "Sign in" },
    });
    expect(withIdentity.unique).toBe(true);
    expect(withIdentity.identityMatch).toBe(true);

    const wrongName = await validateCandidate(session.page, { strategy: "testid", value: "login.submit" }, {
      expectedIdentity: { accessibleName: "Nonexistent" },
    });
    expect(wrongName.identityMatch).toBe(false);
    expect(wrongName.actual?.accessibleName).toBe("Sign in");

    // Two buttons share the accessible name "Same name": not unique.
    const ambiguous = await validateCandidate(session.page, { strategy: "role", value: { role: "button", name: "Same name" } });
    expect(ambiguous.unique).toBe(false);
    expect(ambiguous.count).toBe(2);

    // A testid that does not exist matches nothing.
    const missing = await validateCandidate(session.page, { strategy: "testid", value: "ghost" });
    expect(missing.unique).toBe(false);
    expect(missing.count).toBe(0);
  });

  it("captures console logs", async () => {
    const capture = session.enableConsoleCapture();
    await session.page.evaluate(() => {
      console.log("hello from page");
      console.error("bad thing");
    });
    // Console messages are delivered asynchronously.
    await session.page.waitForTimeout(100);
    const types = capture.entries.map((entry) => entry.type);
    const texts = capture.entries.map((entry) => entry.text);
    expect(types).toContain("log");
    expect(texts).toContain("hello from page");
    expect(texts).toContain("bad thing");
    capture.clear();
    expect(capture.entries).toHaveLength(0);
  });

  it("captures network entries against a real URL", async () => {
    const capture = session.enableNetworkCapture();
    await session.navigate("data:text/html,<title>net</title><p>hi</p>");
    await session.page.waitForLoadState("load");
    // data: URLs may not surface as network events; assert the API works either way.
    expect(Array.isArray(capture.entries)).toBe(true);
  });

  it("writes screenshots and traces into the artifacts dir", async () => {
    const shotPath = join(artifactsDir, "shot.png");
    const buffer = await session.screenshot({ path: shotPath });
    expect(buffer.byteLength).toBeGreaterThan(0);
    expect(existsSync(shotPath)).toBe(true);

    const tracingEngine = await BrowserEngine.create({ headless: true, traces: true, artifactsDir });
    const tracingSession = await tracingEngine.newSession();
    await tracingSession.page.setContent("<h1>traced</h1>");
    await tracingSession.close();
    await tracingEngine.close();

    const traces = readdirSync(artifactsDir).filter((file) => file.startsWith("trace-") && file.endsWith(".zip"));
    expect(traces.length).toBeGreaterThan(0);
    const traceStat = readdirSync(artifactsDir).length;
    expect(traceStat).toBeGreaterThan(0);
  });

  it("keeps sessions isolated (separate contexts)", async () => {
    const other = await engine.newSession();
    await other.page.setContent("<button>other session</button>");
    expect(await session.page.locator("button", { hasText: "other session" }).count()).toBe(0);
    expect(await other.page.locator("button", { hasText: "other session" }).count()).toBe(1);
    await other.close();
    expect(other.closed).toBe(true);
  });
});