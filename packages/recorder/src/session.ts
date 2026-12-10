import { newId, nowIso } from "@sentinelqa/core";
import { BrowserEngine, type BrowserSession, type Page } from "@sentinelqa/browser";
import type { RecordedDomEvent, RecordedElement } from "@sentinelqa/browser";
import { identifyElement, isFocusOnlyTarget, stableKey } from "./identify.js";
import type { IdentifiedTarget, Recording, RecordingOptions, RecordedAction } from "./types.js";

/**
 * Recorder session (instructions §12): wraps a live browser session, installs
 * the in-page recorder and coalesces raw DOM events into high-level actions.
 *
 * Coalescing rules:
 * - keystroke `input` events are buffered per field and flushed as a single
 *   `fill` when the field changes (blur) or before any other action;
 * - `change` on a select → `select`; on a checkbox/radio → `check`;
 * - `click` on a checkbox/radio is skipped (the following `change` records it);
 * - page transitions are tracked via Playwright `framenavigated` (full loads
 *   AND same-document hash routes), so a click that navigates still records
 *   its `navigate` action even though no further DOM events follow.
 */
export class RecorderSession {
  readonly recordingId: string;
  readonly projectId: string;
  readonly startUrl: string;
  readonly namespace: string | undefined;
  readonly session: BrowserSession;
  readonly #onAction: ((action: RecordedAction) => void) | undefined;

  readonly #actions: RecordedAction[] = [];
  readonly #pages: string[] = [];
  readonly #pendingFills = new Map<string, { target: IdentifiedTarget; value: string; at: string }>();
  readonly #startedAt: string;
  #lastUrl: string;
  #finished = false;

  private constructor(session: BrowserSession, options: RecordingOptions, recordingId: string, lastUrl: string) {
    this.session = session;
    this.projectId = options.projectId;
    this.startUrl = options.startUrl;
    this.namespace = options.namespace;
    this.recordingId = recordingId;
    this.#onAction = options.onAction;
    this.#startedAt = nowIso();
    this.#lastUrl = lastUrl;
  }

  /** Single write path: records an action and notifies the live-stream hook. */
  #push(action: RecordedAction): void {
    this.#actions.push(action);
    this.#onAction?.(action);
  }

  /**
   * Navigation source of truth: Playwright's framenavigated events. A click
   * that triggers a full navigation (form submit, redirect, SPA hash route)
   * produces no further DOM events, so DOM-event pathname heuristics alone
   * would miss the transition entirely.
   */
  #recordNavigation(url: string, at: string): void {
    if (this.#finished || url === this.#lastUrl) return;
    this.#flushPendingFills();
    this.#lastUrl = url;
    this.#pages.push(url);
    this.#push({ kind: "navigate", url, at });
  }

  /** Opens a browser session, navigates to `startUrl` and starts recording. */
  static async create(engine: BrowserEngine, options: RecordingOptions): Promise<RecorderSession> {
    const session = await engine.newSession();
    await session.navigate(options.startUrl, "load");
    const currentUrl = session.page.url();
    const recordingId = newId("rec");
    const recorder = new RecorderSession(session, options, recordingId, currentUrl);
    recorder.#pages.push(currentUrl);
    recorder.#push({ kind: "navigate", url: currentUrl, at: nowIso() });
    // Track page transitions (full loads AND same-document hash routes).
    session.page.on("framenavigated", (frame) => {
      if (frame === session.page.mainFrame()) recorder.#recordNavigation(frame.url(), nowIso());
    });
    await session.enableRecording((event) => recorder.handleEvent(event));
    return recorder;
  }

  /** The underlying page (drivable by tests / a streaming UI). */
  get page(): Page {
    return this.session.page;
  }

  /** Actions recorded so far (pending fills are not yet flushed). */
  get actions(): readonly RecordedAction[] {
    return this.#actions;
  }

  #identify(element: RecordedElement): IdentifiedTarget {
    return identifyElement(element, this.namespace);
  }

  #flushPendingFills(): void {
    for (const [key, pending] of this.#pendingFills) {
      this.#push({ kind: "fill", target: pending.target, value: pending.value, at: pending.at });
      this.#pendingFills.delete(key);
    }
  }

  /** Processes one raw DOM event (called by the in-page binding). */
  handleEvent(event: RecordedDomEvent): void {
    if (this.#finished) return;

    const role = event.kind === "click" || event.kind === "input" || event.kind === "change" ? event.element.role : null;
    const type = event.kind === "click" || event.kind === "input" || event.kind === "change" ? (event.element.type ?? "").toLowerCase() : "";
    const isChoice = role === "checkbox" || role === "radio" || type === "checkbox" || type === "radio";

    switch (event.kind) {
      case "click": {
        if (role === "checkbox" || role === "radio") return; // the change event records it
        this.#flushPendingFills();
        if (isFocusOnlyTarget(event.element)) return; // focus-only noise; fills record the interaction
        this.#push({ kind: "click", target: this.#identify(event.element), at: event.at });
        break;
      }
      case "input": {
        const key = stableKey(event.element);
        this.#pendingFills.set(key, { target: this.#identify(event.element), value: event.value, at: event.at });
        break;
      }
      case "change": {
        const key = stableKey(event.element);
        if (role === "combobox" || role === "listbox" || event.element.tag === "select") {
          this.#flushPendingFills();
          this.#push({ kind: "select", target: this.#identify(event.element), value: event.value, at: event.at });
        } else if (isChoice) {
          this.#flushPendingFills();
          this.#push({ kind: "check", target: this.#identify(event.element), checked: event.checked === true, at: event.at });
        } else {
          const pending = this.#pendingFills.get(key);
          if (pending !== undefined) {
            this.#pendingFills.delete(key);
            this.#push({ kind: "fill", target: pending.target, value: pending.value, at: event.at });
          } else {
            this.#push({ kind: "fill", target: this.#identify(event.element), value: event.value, at: event.at });
          }
        }
        break;
      }
      case "submit": {
        this.#flushPendingFills();
        this.#push({ kind: "submit", form: event.form, at: event.at });
        break;
      }
    }
  }

  /** Finalizes the recording and closes the browser session. */
  async stop(): Promise<Recording> {
    this.#flushPendingFills();
    this.#finished = true;
    const recording: Recording = {
      recordingId: this.recordingId,
      startUrl: this.startUrl,
      actions: [...this.#actions],
      pages: [...this.#pages],
      startedAt: this.#startedAt,
      finishedAt: nowIso(),
    };
    await this.session.close();
    return recording;
  }
}
