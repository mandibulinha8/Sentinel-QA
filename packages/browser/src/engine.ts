import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { newId, nowIso } from "@sentinelqa/core";
import type { LocatorCandidate } from "@sentinelqa/elements";
import {
  chromium,
  firefox,
  webkit,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type ConsoleMessage,
  type Locator,
  type Page,
} from "playwright";
import { collectSemanticData } from "./inpage.js";
import { buildLocator, ensureCollectorShim } from "./locator.js";
import { sentinelqaRecorderInit, type RecordedDomEvent } from "./recording.js";
import type {
  ConsoleLogEntry,
  EngineConfig,
  NetworkEntry,
  ObservedForm,
  ObservationSnapshot,
  SemanticElement,
  SemanticSnapshot,
  SessionOptions,
  WaitUntilState,
} from "./types.js";

/**
 * Browser engine over Playwright (instructions §3).
 *
 * One engine owns one browser process; sessions own isolated contexts/pages
 * (instructions §19: isolated executions). Storage states enable authenticated
 * sessions per user/role.
 */

const BROWSERS = { chromium, firefox, webkit } as const;

/**
 * Serializes the in-page recorder into a single self-sufficient script string.
 *
 * Transpilers with keepNames (tsx/esbuild) inject `__name(fn, "label")` calls
 * for the recorder's named helpers; Playwright ships only the function source,
 * so those calls would reference a missing helper in the page. Prepending a
 * plain-string shim (never transformed) makes the script work under any
 * transpiler and on every navigation (addInitScript).
 */
function recorderInitScriptSource(): string {
  const shim = "if (typeof globalThis.__name === 'undefined') { globalThis.__name = function (target) { return target; }; }";
  return `(function () { ${shim} ${sentinelqaRecorderInit.toString()} sentinelqaRecorderInit(); })();`;
}

export interface ConsoleCapture {
  readonly entries: ConsoleLogEntry[];
  clear(): void;
}

export interface NetworkCapture {
  readonly entries: NetworkEntry[];
  clear(): void;
}

export class BrowserSession {
  readonly id: string;
  readonly page: Page;
  readonly context: BrowserContext;
  readonly #config: EngineConfig;
  readonly #tracePath: string | undefined;
  #closed = false;
  #recordingEnabled = false;

  constructor(page: Page, context: BrowserContext, config: EngineConfig, tracePath?: string) {
    this.id = newId("sess");
    this.page = page;
    this.context = context;
    this.#config = config;
    this.#tracePath = tracePath;
  }

  get testIdAttribute(): string {
    return this.#config.testIdAttribute ?? "data-testid";
  }

  /** Builds a live locator for a registry candidate (deterministic strategies). */
  locator(candidate: LocatorCandidate): Locator {
    return buildLocator(this.page, candidate, this.testIdAttribute);
  }

  async navigate(target: string, waitUntil: WaitUntilState = "load"): Promise<void> {
    await this.page.goto(target, { waitUntil });
  }

  /**
   * Real page reload. Used by the explorer's state recovery when navigating to
   * a recorded URL is a same-document no-op (identical URL) and the DOM stayed
   * in a different state (open dialogs/overlays). Browser storage (including
   * authenticated sessions) survives the reload.
   */
  async reload(waitUntil: WaitUntilState = "load"): Promise<void> {
    await this.page.reload({ waitUntil });
  }

  /**
   * Waits until the DOM stops mutating (quiescence) or a bounded deadline is
   * reached. Async-rendered content (tables populated after a fetch, delayed
   * widgets) otherwise makes captures timing-dependent: the same logical state
   * fingerprints differently depending on when it is observed. The explorer
   * settles before capturing so observations converge on the stable variant.
   *
   * @param windowMs quiet period required to consider the DOM stable
   * @param maxMs    hard cap — never blocks exploration on endlessly
   *                 mutating pages (animations, polling, clocks)
   */
  /**
   * Waits until the DOM is quiescent: enough time for async-rendered content
   * (tables populated after a fetch, delayed widgets) plus a quiet period
   * after the last mutation. Otherwise the same logical state fingerprints
   * differently depending on WHEN it is captured. Bounded: endlessly mutating
   * pages (animations, polling, clocks) never block exploration.
   *
   * - `minMs`: minimum observation time for quiet-from-start pages
   * - `windowMs`: quiet period required after the last mutation
   * - `maxMs`: absolute cap
   */
  async waitForDomQuiescence(options: { windowMs?: number; minMs?: number; maxMs?: number } = {}): Promise<void> {
    const windowMs = options.windowMs ?? 200;
    const minMs = options.minMs ?? 400;
    const maxMs = options.maxMs ?? 2_500;
    await this.page.evaluate(
      ({ window, min, max }) =>
        new Promise<void>((resolve) => {
          let settled = false;
          let quietTimer: ReturnType<typeof setTimeout> | undefined;
          let initialTimer: ReturnType<typeof setTimeout> | undefined;
          function done(): void {
            if (settled) return;
            settled = true;
            clearTimeout(quietTimer);
            clearTimeout(initialTimer);
            clearTimeout(deadlineTimer);
            observer.disconnect();
            resolve();
          }
          // Absolute cap: never wait longer than maxMs.
          const deadlineTimer = setTimeout(done, max);
          // Quiet from the start: give async content `min` ms to begin rendering.
          initialTimer = setTimeout(done, min);
          const observer = new MutationObserver(() => {
            // Content is actively changing: require a full quiet window after
            // the last mutation (the minimum wait no longer applies).
            clearTimeout(initialTimer);
            clearTimeout(quietTimer);
            quietTimer = setTimeout(done, window);
          });
          observer.observe(document.documentElement, {
            subtree: true,
            childList: true,
            attributes: true,
            characterData: true,
          });
        }),
      { window: windowMs, min: minMs, max: maxMs },
    );
  }

  async screenshot(options: { path?: string; fullPage?: boolean } = {}): Promise<Buffer> {
    return this.page.screenshot({ path: options.path, fullPage: options.fullPage ?? false });
  }

  /**
   * Coordinate-based interaction — the EXPLICIT exception of instructions
   * §6: allowed only when no reasonable DOM alternative exists (canvas
   * regions, locator-less targets). Requires an explicit reason (the visual
   * dependency verdict); callers must mark affected tests as visual-dependent
   * since coordinate interactions are potentially less reproducible.
   */
  async clickAtViewportPoint(point: { x: number; y: number }, options: { reason: string }): Promise<void> {
    if (options.reason.trim() === "") {
      throw new Error(
        "Coordinate interaction requires an explicit reason: it is only allowed when no DOM alternative exists (instructions §6)",
      );
    }
    await this.page.mouse.click(point.x, point.y);
  }

  /**
   * Semantic snapshot of the main frame: interactive elements with role,
   * accessible name, test ids, values and boxes (fed to the Knowledge Base
   * and the element registry in later phases).
   */
  async captureSemanticSnapshot(maxElements = 400): Promise<SemanticSnapshot> {
    await ensureCollectorShim(this.page);
    const elements = (await this.page.evaluate(collectSemanticData, {
      mode: "snapshot",
      maxElements,
    })) as SemanticElement[];
    return {
      url: this.page.url(),
      title: await this.page.title(),
      capturedAt: nowIso(),
      elements,
    };
  }

  /**
   * Full observation for the AI explorer (instructions §7): elements, headings
   * and form structures in one page evaluate. Feeds state fingerprints (KB)
   * and the exploration frontier.
   */
  async captureObservation(maxElements = 400): Promise<ObservationSnapshot> {
    await ensureCollectorShim(this.page);
    const result = (await this.page.evaluate(collectSemanticData, {
      mode: "observe",
      maxElements,
    })) as { elements: SemanticElement[]; headings: string[]; forms: ObservedForm[] };
    return {
      url: this.page.url(),
      title: await this.page.title(),
      capturedAt: nowIso(),
      headings: result.headings,
      forms: result.forms,
      elements: result.elements,
    };
  }

  enableConsoleCapture(): ConsoleCapture {
    const entries: ConsoleLogEntry[] = [];
    const handler = (message: ConsoleMessage): void => {
      entries.push({ type: message.type(), text: message.text(), at: nowIso() });
    };
    this.page.on("console", handler);
    return {
      entries,
      clear(): void {
        entries.length = 0;
      },
    };
  }

  enableNetworkCapture(): NetworkCapture {
    const entries: NetworkEntry[] = [];
    const byRequest = new Map<unknown, NetworkEntry>();
    this.page.on("request", (request) => {
      const entry: NetworkEntry = {
        method: request.method(),
        url: request.url(),
        resourceType: request.resourceType(),
        status: null,
        ok: null,
        at: nowIso(),
      };
      byRequest.set(request, entry);
      entries.push(entry);
    });
    this.page.on("response", (response) => {
      const entry = byRequest.get(response.request());
      if (entry !== undefined) {
        entry.status = response.status();
        entry.ok = response.ok();
      }
    });
    return {
      entries,
      clear(): void {
        entries.length = 0;
        byRequest.clear();
      },
    };
  }

  get closed(): boolean {
    return this.#closed;
  }

  /**
   * Installs the in-page interaction recorder (instructions §12). The QA's
   * real clicks/edits/submissions are streamed to `onEvent` through an exposed
   * binding. Must be called before navigating; the hook is re-installed on
   * every navigation via addInitScript and once on the current document.
   */
  async enableRecording(onEvent: (event: RecordedDomEvent) => void): Promise<void> {
    if (this.#recordingEnabled) {
      throw new Error("Recording is already enabled on this session");
    }
    if (this.#closed) {
      throw new Error("Cannot enable recording on a closed session");
    }
    this.#recordingEnabled = true;
    const source = recorderInitScriptSource();
    await this.page.exposeBinding("__sentinelqaRecordEvent", (_source, payload: RecordedDomEvent) => {
      onEvent(payload);
    });
    await this.page.addInitScript(source);
    // Inject into the current document too (addInitScript only runs on future loads).
    await this.page.evaluate(source).catch(() => undefined);
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#tracePath !== undefined && this.#config.traces === true) {
      try {
        await this.context.tracing.stop({ path: this.#tracePath });
      } catch {
        // tracing may already be stopped; never block session close
      }
    }
    await this.context.close();
  }
}

export class BrowserEngine {
  readonly #browser: Browser;
  readonly #config: EngineConfig;
  #sessions: BrowserSession[] = [];
  #closed = false;

  private constructor(browser: Browser, config: EngineConfig) {
    this.#browser = browser;
    this.#config = config;
  }

  static async create(config: EngineConfig = {}): Promise<BrowserEngine> {
    const kind = config.browser ?? "chromium";
    const browserType = BROWSERS[kind];
    const browser = await browserType.launch({ headless: config.headless ?? true });
    return new BrowserEngine(browser, config);
  }

  get config(): EngineConfig {
    return this.#config;
  }

  get closed(): boolean {
    return this.#closed;
  }

  async newSession(options: SessionOptions = {}): Promise<BrowserSession> {
    if (this.#closed) {
      throw new Error("Cannot create sessions on a closed engine");
    }
    const contextOptions: BrowserContextOptions = {
      viewport: this.#config.viewport ?? { width: 1440, height: 900 },
    };
    if (options.storageStatePath !== undefined) {
      contextOptions.storageState = options.storageStatePath;
    }
    const context = await this.#browser.newContext(contextOptions);

    let tracePath: string | undefined;
    if (this.#config.traces === true) {
      const artifactsDir = this.#config.artifactsDir ?? "./artifacts";
      mkdirSync(artifactsDir, { recursive: true });
      tracePath = join(artifactsDir, `trace-${newId("sess")}.zip`);
      await context.tracing.start({ screenshots: true, snapshots: true });
    }

    const page = await context.newPage();
    const session = new BrowserSession(page, context, this.#config, tracePath);
    this.#sessions.push(session);
    return session;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await Promise.all(this.#sessions.map((session) => session.close().catch(() => undefined)));
    this.#sessions = [];
    await this.#browser.close();
  }
}