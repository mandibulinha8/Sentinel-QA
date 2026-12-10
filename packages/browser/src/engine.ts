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

  async screenshot(options: { path?: string; fullPage?: boolean } = {}): Promise<Buffer> {
    return this.page.screenshot({ path: options.path, fullPage: options.fullPage ?? false });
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