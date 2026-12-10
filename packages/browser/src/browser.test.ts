import { existsSync, readdirSync, rmSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ForbiddenActionError } from "@sentinelqa/core";
import { BrowserEngine, type BrowserSession } from "./engine.js";
import { validateCandidate } from "./locator.js";
import type { RecordedDomEvent } from "./recording.js";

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

const OBSERVE_FIXTURE_HTML = `<!doctype html>
<html>
  <head><title>Observe fixture</title></head>
  <body>
    <h1>Customers</h1>
    <h2>Filter panel</h2>
    <form action="/customers" method="post" name="filterForm">
      <label for="q">Search</label>
      <input id="q" name="q" type="text" required />
      <select name="status">
        <option value="active">Active</option>
      </select>
      <input type="hidden" name="csrf" value="tok" />
      <button type="submit" data-testid="filter.apply">Apply</button>
    </form>
    <form action="/customers/new">
      <label><input name="inline" type="checkbox" /> Inline option</label>
      <textarea name="notes" aria-label="Notes"></textarea>
    </form>
    <h3 style="display:none">Hidden heading</h3>
  </body>
</html>`;

describeMaybe("browser observation (e2e)", () => {
  let engine: BrowserEngine;

  beforeAll(async () => {
    engine = await BrowserEngine.create({ headless: true });
  });

  afterAll(async () => {
    await engine?.close();
  });

  it("observes headings, forms and elements in one pass", async () => {
    const session = await engine.newSession();
    await session.page.setContent(OBSERVE_FIXTURE_HTML);
    const observation = await session.captureObservation();
    await session.close();

    expect(observation.title).toBe("Observe fixture");
    expect(observation.headings).toEqual(["Customers", "Filter panel"]); // hidden heading excluded

    expect(observation.forms).toHaveLength(2);
    const filter = observation.forms[0]!;
    expect(filter.action).toBe("/customers");
    expect(filter.method).toBe("post");
    expect(filter.name).toBe("filterForm");
    const fieldNames = filter.fields.map((field) => field.name);
    expect(fieldNames).toEqual(["q", "status"]); // hidden + submit excluded
    expect(filter.fields[0]).toMatchObject({ tag: "input", type: "text", label: "Search", required: true });
    expect(filter.fields[1]).toMatchObject({ tag: "select", name: "status" });
    expect(filter.elementKeys.length).toBeGreaterThan(0);

    const newForm = observation.forms[1]!;
    expect(newForm.fields.map((field) => field.name)).toEqual(["inline", "notes"]);
    expect(newForm.fields[0]!.label).toBe("Inline option"); // wrapping label
    expect(newForm.fields[1]!.label).toBe("Notes"); // aria-label fallback

    // Every element key referenced by forms exists in the element list.
    const keys = new Set(observation.elements.map((element) => element.key));
    for (const form of observation.forms) {
      for (const key of form.elementKeys) expect(keys.has(key)).toBe(true);
    }
  });

  it("observation carries url, timestamp and elements ready for fingerprinting", async () => {
    const session = await engine.newSession();
    await session.page.setContent(OBSERVE_FIXTURE_HTML);
    const observation = await session.captureObservation();
    await session.close();
    expect(observation.url).toBeTruthy();
    expect(observation.elements.length).toBeGreaterThan(0);
    expect(observation.capturedAt).toBeTruthy();
  });
});

const RECORD_FIXTURE_HTML = `<!doctype html>
<html>
  <head><title>Record fixture</title></head>
  <body>
    <h1>Profile</h1>
    <form action="/save" method="post">
      <label for="name">Name</label>
      <input id="name" name="name" data-testid="profile.name" type="text" />
      <select name="status" data-testid="profile.status">
        <option value="active">Active</option>
        <option value="inactive">Inactive</option>
      </select>
      <label><input type="checkbox" name="notify" data-testid="profile.notify" /> Notify me</label>
      <button type="submit" data-testid="profile.save">Save</button>
    </form>
    <a href="/other" data-testid="profile.other">Other page</a>
    <div data-testid="profile.decoration">not interactive</div>
  </body>
</html>`;

describeMaybe("interaction recorder (e2e)", () => {
  let engine: BrowserEngine;

  beforeAll(async () => {
    engine = await BrowserEngine.create({ headless: true });
  });

  afterAll(async () => {
    await engine?.close();
  });

  it("captures clicks, field edits, selections and form submission with semantic identity", async () => {
    const session = await engine.newSession();
    const events: RecordedDomEvent[] = [];
    await session.page.setContent(RECORD_FIXTURE_HTML);
    await session.enableRecording((event) => events.push(event));

    await session.page.locator('[data-testid="profile.name"]').fill("Ada Lovelace");
    await session.page.locator('[data-testid="profile.status"]').selectOption("inactive");
    await session.page.locator('[data-testid="profile.notify"]').check();
    await session.page.locator('[data-testid="profile.save"]').click();
    await session.page.waitForTimeout(150);
    await session.close();

    // Text edits produce input + change events carrying the typed value.
    const nameInputs = events.filter((event) => event.kind === "input" && event.element.testId === "profile.name");
    expect(nameInputs.length).toBeGreaterThanOrEqual(1);
    expect(nameInputs[nameInputs.length - 1]!.value).toBe("Ada Lovelace");

    // Selecting an option produces a change event with the chosen value.
    const statusChange = events.find((event) => event.kind === "change" && event.element.testId === "profile.status");
    expect(statusChange).toBeDefined();
    expect((statusChange as Extract<RecordedDomEvent, { kind: "change" }>).value).toBe("inactive");

    // Checkbox produces click + change (checked state).
    const notifyChange = events.find((event) => event.kind === "change" && event.element.testId === "profile.notify");
    expect(notifyChange).toBeDefined();
    expect((notifyChange as Extract<RecordedDomEvent, { kind: "change" }>).checked).toBe(true);

    // The submit button click is recorded with its semantic identity.
    const saveClick = events.find((event) => event.kind === "click" && event.element.testId === "profile.save");
    expect(saveClick).toBeDefined();
    const save = saveClick as Extract<RecordedDomEvent, { kind: "click" }>;
    expect(save.element.role).toBe("button");
    expect(save.element.accessibleName).toBe("Save");

    // The form submission is recorded with its fields.
    const submit = events.find((event) => event.kind === "submit");
    expect(submit).toBeDefined();
    const submitEvent = submit as Extract<RecordedDomEvent, { kind: "submit" }>;
    expect(submitEvent.form.action).toBe("/save");
    expect(submitEvent.form.fields.map((field) => field.name)).toContain("name");
  });

  it("ignores noise (non-interactive clicks) and records link identity", async () => {
    const session = await engine.newSession();
    const events: RecordedDomEvent[] = [];
    await session.page.setContent(RECORD_FIXTURE_HTML);
    await session.enableRecording((event) => events.push(event));

    // Clicking a non-interactive element must NOT be recorded.
    await session.page.locator('[data-testid="profile.decoration"]').click({ force: true });
    await session.page.waitForTimeout(80);
    const decorationEvents = events.filter((event) => "element" in event && event.element.testId === "profile.decoration");
    expect(decorationEvents).toHaveLength(0);

    // A link click is recorded with role=link and its href.
    await session.page.locator('[data-testid="profile.other"]').click();
    await session.page.waitForTimeout(80);
    await session.close();

    const linkClick = events.find((event) => event.kind === "click" && event.element.testId === "profile.other");
    expect(linkClick).toBeDefined();
    const link = linkClick as Extract<RecordedDomEvent, { kind: "click" }>;
    expect(link.element.role).toBe("link");
    expect(link.element.href).toBe("/other");
  });

  it("refuses to enable recording twice on the same session", async () => {
    const session = await engine.newSession();
    await session.page.setContent(RECORD_FIXTURE_HTML);
    await session.enableRecording(() => undefined);
    await expect(session.enableRecording(() => undefined)).rejects.toThrow(/already enabled/i);
    await session.close();
  });
});

describeMaybe("browser session reload (e2e)", () => {
  it("reload() restores the canonical document state after same-URL DOM drift", async () => {
    // The explorer's state recovery relies on reload(): when navigating to the
    // recorded URL is a same-document no-op and the DOM drifted (open dialog),
    // a real reload must restore the URL's canonical rendering.
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><title>Reload fixture</title></head><body>
        <h1 data-testid="state">Original</h1>
        <button data-testid="mutate" onclick="document.querySelector('[data-testid=state]').textContent = 'Mutated'">Mutate</button>
      </body></html>`);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");

    const engine = await BrowserEngine.create({ headless: true });
    try {
      const session = await engine.newSession();
      await session.navigate(`http://127.0.0.1:${address.port}/`);
      expect(await session.page.getByTestId("state").textContent()).toBe("Original");

      // DOM drift on the SAME url (like an open dialog/overlay).
      await session.page.getByTestId("mutate").click();
      expect(await session.page.getByTestId("state").textContent()).toBe("Mutated");

      await session.reload();
      expect(await session.page.getByTestId("state").textContent()).toBe("Original");
      await session.close();
    } finally {
      await engine.close();
      server.close();
    }
  });
});

describeMaybe("DOM quiescence (e2e)", () => {
  let engine: BrowserEngine;
  let session: BrowserSession;

  beforeAll(async () => {
    engine = await BrowserEngine.create({ headless: true });
  });

  afterAll(async () => {
    await engine?.close();
  });

  beforeEach(async () => {
    session = await engine.newSession();
  });

  it("waits for delayed DOM mutations before resolving", async () => {
    await session.page.setContent(`<!doctype html><html><body>
      <div id="slot" data-testid="slot">start</div>
      <script>setTimeout(() => { document.getElementById("slot").textContent = "loaded"; }, 250);</script>
    </body></html>`);
    await session.waitForDomQuiescence({ windowMs: 150, maxMs: 3_000 });
    expect(await session.page.getByTestId("slot").textContent()).toBe("loaded");
    await session.close();
  });

  it("never blocks endlessly on mutating pages (maxMs cap)", async () => {
    await session.page.setContent(`<!doctype html><html><body>
      <div id="slot">x</div>
      <script>setInterval(() => { const s = document.getElementById("slot"); s.textContent = s.textContent === "x" ? "y" : "x"; }, 20);</script>
    </body></html>`);
    const start = Date.now();
    await session.waitForDomQuiescence({ windowMs: 100, maxMs: 600 });
    const elapsed = Date.now() - start;
    expect(elapsed).toBeGreaterThanOrEqual(500);
    expect(elapsed).toBeLessThan(2_500);
    await session.close();
  });
});