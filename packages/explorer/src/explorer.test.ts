import { createServer, type Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDatabase, createProjectsRepository, migrate, openDatabase } from "@sentinelqa/db";
import { BrowserEngine, type BrowserSession } from "@sentinelqa/browser";
import { createKbRepository, type KbRepository } from "@sentinelqa/kb";
import { explore } from "./explorer.js";
import type { ExplorerEvent } from "./types.js";

/**
 * Explorer end-to-end tests: a real Chromium session explores a local fixture
 * app (three linked pages with forms, links and a destructive button) and the
 * resulting knowledge graph is asserted against the SQLite KB.
 *
 * Gated like the other browser tests:
 *   SENTINELQA_E2E=1 pnpm vitest run packages/explorer
 */

const E2E_ENABLED = process.env["SENTINELQA_E2E"] === "1";
const describeMaybe = E2E_ENABLED ? describe : describe.skip;

const PAGES: Record<string, string> = {
  "/": `<!doctype html><html><head><title>Home</title></head><body>
    <h1>Home</h1>
    <a href="/customers" data-testid="nav.customers">Customers</a>
    <a href="/login" data-testid="nav.login">Login</a>
    <button data-testid="nav.logout">Logout</button>
  </body></html>`,
  "/customers": `<!doctype html><html><head><title>Customers</title></head><body>
    <h1>Customers</h1>
    <form action="/customers/search" method="get" data-testid="customers.form">
      <label for="q">Search</label>
      <input id="q" name="q" type="text" data-testid="customers.q" />
      <button type="submit" data-testid="customers.submit">Search</button>
    </form>
    <button data-testid="customers.ping" onclick="fetch('/api/health')">Ping API</button>
    <a href="/" data-testid="nav.home">Home</a>
    <button data-testid="customers.delete">Delete customer</button>
  </body></html>`,
  "/login": `<!doctype html><html><head><title>Login</title></head><body>
    <h1>Login</h1>
    <form action="/login" method="post" data-testid="login.form">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" data-testid="login.email" required />
      <label for="pass">Password</label>
      <input id="pass" name="pass" type="password" data-testid="login.pass" required />
      <button type="submit" data-testid="login.submit">Sign in</button>
    </form>
    <a href="/" data-testid="nav.home">Home</a>
  </body></html>`,
  "/panel": `<!doctype html><html><head><title>Panel</title></head><body>
    <h1>Panel</h1>
    <button data-testid="open.dialog">Open dialog</button>
    <button data-testid="panel.toggle">Toggle panel</button>
    <div id="dialog" hidden>
      <h2>Dialog</h2>
      <button data-testid="dialog.close">Close</button>
    </div>
    <div id="panel" hidden>
      <h2>Panel</h2>
      <button data-testid="panel.close">Close panel</button>
    </div>
    <script>
      document.querySelector('[data-testid="open.dialog"]').addEventListener("click", () => {
        document.getElementById("dialog").hidden = false;
      });
      document.querySelector('[data-testid="dialog.close"]').addEventListener("click", () => {
        document.getElementById("dialog").hidden = true;
      });
      document.querySelector('[data-testid="panel.toggle"]').addEventListener("click", () => {
        const panel = document.getElementById("panel");
        panel.hidden = !panel.hidden;
      });
      document.querySelector('[data-testid="panel.close"]').addEventListener("click", () => {
        document.getElementById("panel").hidden = true;
      });
    </script>
  </body></html>`,
  "/hash": `<!doctype html><html><head><title>Hash fixture</title></head><body>
    <h1>Hash routing</h1>
    <a href="#panel" data-testid="nav.hashpanel">Show panel via hash</a>
    <div id="panel" hidden>
      <h2>Hash panel</h2>
      <a href="#/" data-testid="nav.hashhome">Back to hash home</a>
    </div>
    <script>
      function applyHash() {
        document.getElementById("panel").hidden = window.location.hash !== "#panel";
      }
      window.addEventListener("hashchange", applyHash);
      applyHash();
    </script>
  </body></html>`,
  "/slow": `<!doctype html><html><head><title>Slow</title></head><body>
    <h1>Slow</h1>
    <button data-testid="slow.instant">Instant action</button>
    <div id="late"></div>
    <script>
      setTimeout(() => {
        document.getElementById("late").innerHTML = '<button data-testid="slow.late">Late action</button>';
      }, 200);
    </script>
  </body></html>`,
};

describeMaybe("AI explorer (e2e)", () => {
  let server: Server;
  let baseUrl = "";
  let db: ReturnType<typeof openDatabase>;
  let kb: KbRepository;
  let projectId = "";
  let engine: BrowserEngine;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      const html = PAGES[url.pathname];
      if (html === undefined) {
        res.writeHead(404, { "content-type": "text/html" });
        res.end("<h1>Not found</h1>");
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    if (typeof addr !== "object" || addr === null) throw new Error("no address");
    baseUrl = `http://127.0.0.1:${addr.port}`;

    db = openDatabase();
    migrate(db);
    kb = createKbRepository(db);
    projectId = createProjectsRepository(db).create({ name: "Fixture App", description: "" }).id;
    engine = await BrowserEngine.create({ headless: true });
  });

  afterAll(async () => {
    await engine?.close();
    server?.close();
    if (db !== undefined) closeDatabase(db);
  });

  async function freshSession(): Promise<BrowserSession> {
    return engine.newSession();
  }

  it("discovers pages, states, forms, transitions and endpoints, and persists them", async () => {
    const session = await freshSession();
    const events: ExplorerEvent[] = [];
    const result = await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/`,
      settleMs: 60,
      budget: { maxActions: 12, maxStates: 10, maxDurationMs: 60_000 },
      onEvent: (event) => events.push(event),
    });
    await session.close();

    // The explorer reached multiple distinct states and executed actions.
    expect(result.statesVisited).toBeGreaterThanOrEqual(3);
    expect(result.actionsExecuted).toBeGreaterThanOrEqual(3);
    expect(result.stoppedReason).not.toBe("error");

    // Pages discovered for each route.
    const pages = kb.listNodes({ kind: "page" });
    const paths = pages.map((page) => page.urlPattern).sort();
    expect(paths).toContain("/");
    expect(paths).toContain("/customers");
    expect(paths).toContain("/login");

    // State nodes carry fingerprints and are linked to their page.
    const states = kb.listNodes({ kind: "state", includeStale: true });
    expect(states.length).toBeGreaterThanOrEqual(3);
    for (const state of states) {
      expect(state.fingerprint).toMatch(/^[0-9a-f]{64}$/);
      expect(state.provenance).toBe("observed");
    }

    // Forms discovered from the fixtures.
    const forms = kb.listNodes({ kind: "form" });
    expect(forms.length).toBeGreaterThanOrEqual(2);
    const formNames = forms.map((form) => form.name);
    expect(formNames.some((name) => name === "Search" || name === "Email")).toBe(true);

    // Transitions were recorded between states.
    const transitions = kb.listEdges({ kind: "transitions_to" });
    expect(transitions.length).toBeGreaterThanOrEqual(2);

    // Action nodes exist for the elements the explorer clicked.
    const actions = kb.listNodes({ kind: "action" });
    expect(actions.length).toBeGreaterThanOrEqual(2);

    // The fetch('/api/health') call was observed as an endpoint node.
    const endpoints = kb.listNodes({ kind: "endpoint" });
    expect(endpoints.some((endpoint) => endpoint.name === "GET /api/health")).toBe(true);
    const observedAt = kb.listEdges({ kind: "observed_at" });
    expect(observedAt.length).toBeGreaterThanOrEqual(1);

    // Events streamed during exploration.
    expect(events.some((event) => event.type === "state")).toBe(true);
    expect(events.some((event) => event.type === "action")).toBe(true);
    expect(events.some((event) => event.type === "transition")).toBe(true);
  });

  it("recovers same-URL states with a real reload so siblings are never lost (phase 10.5)", async () => {
    // The fixture is reached through a HASH url (#/panel): navigating to an
    // identical URL (same fragment) is a same-document no-op â€” unlike plain
    // URLs, where goto performs a real navigation. An open dialog therefore
    // keeps the DOM in a different state, and recovery must fall back to a
    // real reload to restore the canonical state (its untried siblings would
    // otherwise be lost).
    //
    // Run 1 (fresh states): discovers base + dialog + panel states.
    const session1 = await freshSession();
    const run1 = await explore(session1, kb, {
      projectId,
      startUrl: `${baseUrl}/panel#/panel`,
      settleMs: 60,
      budget: { maxActions: 8, maxStates: 8, maxDurationMs: 60_000 },
    });
    await session1.close();
    expect(run1.statesVisited).toBeGreaterThanOrEqual(3); // base + dialog + panel
    expect(run1.actionsExecuted).toBeGreaterThanOrEqual(2);

    // Run 2 (states known from run 1): clicking "Open dialog" leads to a KNOWN
    // state, so the base state is re-enqueued while the dialog is open on the
    // SAME url. Navigation to the recorded URL is a same-document no-op; the
    // reload-based recovery must restore the canonical base state so the base
    // state's remaining sibling ("Toggle panel") is still executed. Without
    // the fix the base state was declared transient and run 2 stopped after
    // exactly one action.
    const session2 = await freshSession();
    const run2Events: ExplorerEvent[] = [];
    const run2 = await explore(session2, kb, {
      projectId,
      startUrl: `${baseUrl}/panel#/panel`,
      settleMs: 60,
      budget: { maxActions: 8, maxStates: 8, maxDurationMs: 60_000 },
      onEvent: (event) => run2Events.push(event),
    });
    await session2.close();
    expect(run2.actionsExecuted).toBeGreaterThanOrEqual(2);
    expect(run2.stoppedReason).not.toBe("error");
    expect(run2Events.some((event) => event.message.includes("reloading"))).toBe(true);
  });

  it("explores same-origin fragment links (SPA hash routing, phase 10.5)", async () => {
    const session = await freshSession();
    const result = await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/hash`,
      settleMs: 60,
      budget: { maxActions: 6, maxStates: 6, maxDurationMs: 60_000 },
    });
    await session.close();

    // The fragment link (#panel) was activated and the hash-rendered state was
    // discovered as a distinct state.
    expect(result.actionsExecuted).toBeGreaterThanOrEqual(1);
    expect(result.stoppedReason).not.toBe("error");
    const states = kb.listNodes({ kind: "state", includeStale: true });
    expect(states.some((state) => (state.urlPattern ?? "").includes("#panel"))).toBe(true);
  });

  it("captures async-rendered content via DOM quiescence (phase 10.5)", async () => {
    // settleMs (20) is shorter than the 200ms delay of the late button: the
    // capture must wait for DOM quiescence so async content becomes part of
    // the observed state (and its fingerprint stable across captures).
    const session = await freshSession();
    const events: ExplorerEvent[] = [];
    const result = await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/slow`,
      settleMs: 20,
      budget: { maxActions: 4, maxStates: 4, maxDurationMs: 60_000 },
      onEvent: (event) => events.push(event),
    });
    await session.close();

    expect(result.stoppedReason).not.toBe("error");
    const executed = events.filter((event) => event.type === "action").map((event) => event.action ?? "");
    expect(executed).toContain("Late action");
    const actions = kb.listNodes({ kind: "action" });
    expect(actions.some((action) => action.name === "Late action")).toBe(true);
  });

  it("never activates destructive actions by default (authorization gate)", async () => {
    const session = await freshSession();
    const events: ExplorerEvent[] = [];
    const result = await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/`,
      settleMs: 40,
      budget: { maxActions: 12, maxStates: 10, maxDurationMs: 60_000 },
      onEvent: (event) => events.push(event),
    });
    await session.close();

    // The "Logout" and "Delete customer" buttons must be blocked, not clicked.
    const executedActions = events.filter((event) => event.type === "action").map((event) => event.action ?? "");
    expect(executedActions.some((action) => /logout/i.test(action))).toBe(false);
    expect(executedActions.some((action) => /delete/i.test(action))).toBe(false);

    // A skip was recorded explaining the block.
    const skipped = events.filter((event) => event.type === "skipped").map((event) => event.message);
    expect(skipped.some((message) => /destructive/i.test(message))).toBe(true);
    expect(result.stoppedReason).not.toBe("error");
  });

  it("respects the action budget and reports it", async () => {
    const session = await freshSession();
    const result = await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/`,
      settleMs: 30,
      budget: { maxActions: 2, maxStates: 10, maxDurationMs: 60_000 },
    });
    await session.close();
    expect(result.actionsExecuted).toBeLessThanOrEqual(2);
    // With only 2 actions allowed the run stops on budget (not completion).
    expect(result.stoppedReason).toBe("budget");
    expect(result.reason).toContain("maxActions");
  });

  it("stops cooperatively when shouldStop() flips", async () => {
    const session = await freshSession();
    let actions = 0;
    const result = await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/`,
      settleMs: 30,
      budget: { maxActions: 50, maxStates: 20, maxDurationMs: 60_000 },
      shouldStop: () => actions >= 2,
      onEvent: (event) => {
        if (event.type === "action") actions += 1;
      },
    });
    await session.close();
    expect(result.stoppedReason).toBe("stopped");
    expect(actions).toBeLessThanOrEqual(3); // stops promptly after the threshold
  });

  it("re-exploration does not duplicate state nodes (fingerprint dedup)", async () => {
    const session = await freshSession();
    await explore(session, kb, {
      projectId,
      startUrl: `${baseUrl}/`,
      settleMs: 40,
      budget: { maxActions: 8, maxStates: 8, maxDurationMs: 60_000 },
    });
    await session.close();

    const before = kb.countNodes({ kind: "state", includeStale: true });
    const session2 = await freshSession();
    await explore(session2, kb, {
      projectId,
      startUrl: `${baseUrl}/`,
      settleMs: 40,
      budget: { maxActions: 8, maxStates: 8, maxDurationMs: 60_000 },
    });
    await session2.close();
    const after = kb.countNodes({ kind: "state", includeStale: true });

    // The same fixture produces the same fingerprints â†’ no new state nodes.
    expect(after).toBe(before);
  });
});

