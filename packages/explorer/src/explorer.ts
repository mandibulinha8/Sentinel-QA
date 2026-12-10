import { hashCanonical, nowIso } from "@sentinelqa/core";
import type { BrowserSession, NetworkEntry, ObservationSnapshot, SemanticElement } from "@sentinelqa/browser";
import type { LocatorCandidate } from "@sentinelqa/elements";
import { computeStateFingerprint, type KbRepository, type StateFingerprint } from "@sentinelqa/kb";
import { attemptLogin } from "./login.js";
import { classifyAction } from "./safety.js";
import {
  explorerBudgetSchema,
  explorerSafetySchema,
  type ExplorerEvent,
  type ExplorerLoginOutcome,
  type ExplorerOptions,
  type ExplorerResult,
} from "./types.js";

/**
 * Hybrid explorer (instructions §7): bounded DFS over real browser states.
 *
 * Deterministic core: the frontier is built from observed DOM elements only;
 * an optional semantic reasoner may reorder (never invent) candidates. Every
 * action passes the safety policies (origin allowlist, destructive-action
 * gate) and the strict locator policy before execution. States are recognized
 * by layered fingerprints, persisted in the KB with provenance, and recovered
 * by re-navigation when the DFS backtracks.
 */

const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

const ROLE_PRIORITY = ["button", "link", "tab", "checkbox", "switch", "menuitem", "option", "summary"];

interface ActionCandidate {
  key: string;
  element: SemanticElement;
  locator: LocatorCandidate;
  actionFingerprint: string;
  name: string | null;
  role: string | null;
  testId: string | null;
}

function buildCandidate(element: SemanticElement): LocatorCandidate | null {
  // Strict locator policy order: testid > role+name > id (never ambiguous picks).
  if (element.testId !== null && element.testId !== "") {
    return { strategy: "testid", value: element.testId };
  }
  if (element.role !== null && element.accessibleName !== null && element.accessibleName !== "") {
    return { strategy: "role", value: { role: element.role, name: element.accessibleName, exact: true } };
  }
  if (element.id !== null && element.id !== "") {
    return { strategy: "id", value: element.id };
  }
  return null;
}

function orderCandidates(candidates: ActionCandidate[]): ActionCandidate[] {
  return [...candidates].sort((a, b) => {
    const roleA = ROLE_PRIORITY.indexOf(a.role ?? "");
    const roleB = ROLE_PRIORITY.indexOf(b.role ?? "");
    if (roleA !== roleB) return (roleA === -1 ? ROLE_PRIORITY.length : roleA) - (roleB === -1 ? ROLE_PRIORITY.length : roleB);
    return (a.name ?? "").localeCompare(b.name ?? "");
  });
}

function collectCandidates(
  observation: ObservationSnapshot,
  safety: ReturnType<typeof explorerSafetySchema.parse>,
  origin: string,
  emit: (event: Omit<ExplorerEvent, "at">) => void,
): ActionCandidate[] {
  const out: ActionCandidate[] = [];
  const seenFingerprints = new Set<string>();
  for (const element of observation.elements) {
    const decision = classifyAction(element, safety, origin);
    if (!decision.allowed) {
      // Only surface skips that carry safety meaning (not every textbox).
      if (decision.reason?.includes("safety") || decision.reason?.includes("origins") || decision.reason?.includes("destructive")) {
        emit({
          type: "skipped",
          message: `${element.role ?? element.tag} "${element.accessibleName ?? element.testId ?? "?"}": ${decision.reason}`,
          action: element.accessibleName ?? undefined,
        });
      }
      continue;
    }
    const locator = buildCandidate(element);
    if (locator === null) {
      emit({ type: "skipped", message: `${element.role ?? element.tag} "${element.accessibleName ?? "?"}": no strict locator candidate` });
      continue;
    }
    const actionFingerprint = hashCanonical({
      role: element.role,
      name: element.accessibleName,
      testId: element.testId,
      id: element.id,
    });
    if (seenFingerprints.has(actionFingerprint)) continue;
    seenFingerprints.add(actionFingerprint);
    out.push({
      key: element.key,
      element,
      locator,
      actionFingerprint,
      name: element.accessibleName,
      role: element.role,
      testId: element.testId,
    });
  }
  return orderCandidates(out);
}

export async function explore(session: BrowserSession, kb: KbRepository, options: ExplorerOptions): Promise<ExplorerResult> {
  const budget = explorerBudgetSchema.parse(options.budget ?? {});
  const safety = explorerSafetySchema.parse(options.safety ?? {});
  const settleMs = options.settleMs ?? 350;
  const { projectId, startUrl } = options;

  const startedAt = Date.now();
  const emit = (event: Omit<ExplorerEvent, "at">): void => {
    options.onEvent?.({ ...event, at: nowIso() });
  };

  const startOrigin = new URL(startUrl).origin;
  const allowedOrigins = safety.allowedOrigins ?? [startOrigin];

  /** Job-manager control point (pause/resume/cancel); errors propagate. */
  async function controlPoint(): Promise<void> {
    if (options.control !== undefined) {
      controlError = true;
      try {
        await options.control.checkpoint();
      } finally {
        controlError = false;
      }
    }
  }

  const networkCapture = session.enableNetworkCapture();
  const application = kb.upsertNode({
    kind: "application",
    projectId,
    name: startOrigin,
    urlPattern: startOrigin,
    fingerprint: `app:${projectId}`,
    provenance: "documented",
  }).node;

  let statesVisited = 0;
  let actionsExecuted = 0;
  let actionsSkipped = 0;
  let endpointsObserved = 0;
  let staleDetected = 0;
  let stoppedReason: ExplorerResult["stoppedReason"] = "completed";
  let stopReasonDetail: string | undefined;
  /** Login outcome — present only when credentials were provided. */
  let loginOutcome: ExplorerLoginOutcome | undefined;
  /** True while inside options.control.checkpoint(): its errors must propagate. */
  let controlError = false;

  const visitedFingerprints = new Map<string, string>(); // fingerprint → stateId
  const tried = new Set<string>(); // `${stateId}|${actionFingerprint}`
  const frontier: Array<{ stateId: string; depth: number }> = [];

  function fingerprintOf(observation: ObservationSnapshot): StateFingerprint {
    return computeStateFingerprint(
      {
        url: observation.url,
        title: observation.title,
        headings: observation.headings,
        rolesNames: observation.elements
          .filter((element) => element.visible)
          .map((element) => ({ role: element.role, name: element.accessibleName })),
        forms: observation.forms.map((form) => ({
          action: form.action,
          method: form.method,
          fields: form.fields.map((field) => ({
            tag: field.tag,
            type: field.type,
            name: field.name,
            label: field.label,
            required: field.required,
          })),
        })),
      },
      options.fingerprint ?? {},
    );
  }

  /**
   * settle + DOM quiescence, then capture: async-rendered content (tables
   * populated after a fetch) would otherwise make the same logical state
   * fingerprint differently depending on capture timing. Quiescence is
   * bounded — endlessly mutating pages never block exploration.
   */
  async function settleCapture(): Promise<ObservationSnapshot> {
    await sleep(settleMs);
    await session.waitForDomQuiescence();
    return session.captureObservation();
  }

  /** Persists one observation as page/state/form/endpoint nodes; returns the state id. */
  async function recordObservation(observation: ObservationSnapshot): Promise<{ stateId: string; isNew: boolean; fingerprint: string }> {
    const fingerprint = fingerprintOf(observation);
    const url = new URL(observation.url);
    const path = url.pathname === "/" ? "/" : url.pathname.replace(/\/+$/, "") || "/";

    const page = kb.upsertNode({
      kind: "page",
      projectId,
      parentId: application.id,
      name: observation.title !== "" ? observation.title : path,
      urlPattern: path,
      fingerprint: `page:${path}`,
      provenance: "observed",
      metadata: { origin: url.origin },
    }).node;

    // Churn detection: the same URL yielding a different fingerprint means the
    // previous state is outdated — unless this run already visited it (one URL
    // may legitimately host multiple coexisting states, instructions §4).
    const previousStates = kb.findByUrlPattern(projectId, "state", observation.url);
    for (const previous of previousStates) {
      if (
        previous.fingerprint !== null &&
        previous.fingerprint !== fingerprint.hash &&
        !previous.stale &&
        !visitedFingerprints.has(previous.fingerprint)
      ) {
        kb.markStale([previous.id], true);
        staleDetected += 1;
        emit({ type: "state", message: `state churn detected at ${observation.url}: ${previous.id} marked stale`, fingerprint: fingerprint.hash });
      }
    }

    const existingId = visitedFingerprints.get(fingerprint.hash);
    const existing = existingId !== undefined ? kb.getNode(existingId) : kb.findByFingerprint(projectId, "state", fingerprint.hash);
    if (existing !== undefined) {
      visitedFingerprints.set(fingerprint.hash, existing.id);
      // Rediscovery is re-verification: the state is current again.
      kb.markVerified([existing.id]);
      return { stateId: existing.id, isNew: false, fingerprint: fingerprint.hash };
    }

    const state = kb.upsertNode({
      kind: "state",
      projectId,
      parentId: page.id,
      name: observation.title !== "" ? observation.title : `state ${fingerprint.hash.slice(0, 8)}`,
      urlPattern: observation.url,
      fingerprint: fingerprint.hash,
      provenance: "observed",
      metadata: {
        url: observation.url,
        title: observation.title,
        headings: observation.headings,
        layers: fingerprint.layers,
      },
    }).node;
    visitedFingerprints.set(fingerprint.hash, state.id);
    statesVisited += 1;
    kb.connectEdge({ projectId, fromId: page.id, toId: state.id, kind: "contains", provenance: "observed" });
    emit({ type: "state", message: `discovered state "${state.name}" at ${observation.url}`, fingerprint: fingerprint.hash });

    // Best-effort semantic purpose inference (AI). Stored as inferred metadata;
    // a failure never breaks exploration (deterministic core stays intact).
    if (options.inferPurpose !== undefined) {
      try {
        const purpose = await options.inferPurpose({
          url: observation.url,
          title: observation.title,
          headings: observation.headings,
          forms: observation.forms.map((form) => ({ name: form.name, fields: form.fields })),
        });
        if (purpose !== null) {
          kb.upsertNode({
            kind: "state",
            projectId,
            fingerprint: fingerprint.hash,
            provenance: "observed",
            metadata: { reasoning: { ...purpose, provenance: "inferred", at: nowIso() } },
          });
        }
      } catch {
        // purpose inference is optional; ignore failures
      }
    }

    // Form nodes: structure deduplicated per page+state observation.
    for (const form of observation.forms) {
      const structureHash = hashCanonical({
        action: form.action,
        method: form.method,
        fields: form.fields,
      });
      const formNode = kb.upsertNode({
        kind: "form",
        projectId,
        parentId: page.id,
        name: form.name ?? form.fields[0]?.label ?? `form ${structureHash.slice(0, 8)}`,
        urlPattern: form.action !== null ? new URL(form.action, url).toString() : null,
        fingerprint: `form:${structureHash}`,
        provenance: "observed",
        metadata: { fields: form.fields, method: form.method, action: form.action, stateId: state.id },
      }).node;
      kb.connectEdge({ projectId, fromId: state.id, toId: formNode.id, kind: "contains", provenance: "observed" });
    }

    return { stateId: state.id, isNew: true, fingerprint: fingerprint.hash };
  }

  function recordEndpoints(entries: readonly NetworkEntry[], fromStateId: string): void {
    for (const entry of entries) {
      if (entry.resourceType !== "xhr" && entry.resourceType !== "fetch") continue;
      let parsed: URL;
      try {
        parsed = new URL(entry.url);
      } catch {
        continue;
      }
      if (!allowedOrigins.some((origin) => {
        try {
          return new URL(origin).origin === parsed.origin;
        } catch {
          return false;
        }
      })) {
        continue;
      }
      const name = `${entry.method} ${parsed.pathname}`;
      const endpoint = kb.upsertNode({
        kind: "endpoint",
        projectId,
        parentId: application.id,
        name,
        urlPattern: parsed.pathname,
        fingerprint: `endpoint:${entry.method}:${parsed.pathname}`,
        provenance: "observed",
        metadata: { method: entry.method, status: entry.status },
      }).node;
      kb.connectEdge({ projectId, fromId: fromStateId, toId: endpoint.id, kind: "observed_at", provenance: "observed" });
      endpointsObserved += 1;
      emit({ type: "endpoint", message: `observed endpoint ${name}` });
    }
  }

  function budgetExhausted(): string | null {
    if (actionsExecuted >= budget.maxActions) return `maxActions (${budget.maxActions}) reached`;
    if (Date.now() - startedAt >= budget.maxDurationMs) return `maxDurationMs (${budget.maxDurationMs}) reached`;
    if (visitedFingerprints.size >= budget.maxStates) return `maxStates (${budget.maxStates}) reached`;
    return null;
  }

  try {
    emit({ type: "state", message: `exploration started at ${startUrl}` });
    await session.navigate(startUrl, "load");
    // Let SPAs finish their initial render/redirect before the first capture
    // (transient "restoring…" states must not become knowledge). Quiescence
    // keeps async-rendered content out of the timing fingerprint noise.
    const initial = await settleCapture();
    const initialRecord = await recordObservation(initial);
    let currentStateId = initialRecord.stateId;
    let currentFingerprint = initialRecord.fingerprint;

    // Authenticated exploration (phase 10 extension): ONE deterministic login
    // on the initial state; when it changes the state, exploration continues
    // from the authenticated state (the login state stays in the KB).
    if (options.credentials !== undefined) {
      const attempt = await attemptLogin(session, initial, options.credentials, settleMs, emit);
      loginOutcome = attempt.outcome;
      if (attempt.observation !== undefined) {
        const afterFp = fingerprintOf(attempt.observation);
        const changed = afterFp.hash !== initialRecord.fingerprint || attempt.observation.url !== initial.url;
        const afterRecord = await recordObservation(attempt.observation);
        kb.connectEdge({
          projectId,
          fromId: initialRecord.stateId,
          toId: afterRecord.stateId,
          kind: "transitions_to",
          provenance: "observed",
          metadata: { action: "login", new: afterRecord.isNew },
        });
        if (changed) {
          loginOutcome = { attempted: true, succeeded: true };
          currentStateId = afterRecord.stateId;
          currentFingerprint = afterFp.hash;
          emit({
            type: "transition",
            message: `login succeeded — exploring authenticated state at ${attempt.observation.url}`,
            fingerprint: afterFp.hash,
          });
        } else {
          loginOutcome = {
            attempted: true,
            succeeded: false,
            reason: "state unchanged after login submit (credentials may be invalid)",
          };
          emit({ type: "state", message: "login did not change the state — continuing from the initial state" });
        }
      }
    }

    frontier.push({ stateId: currentStateId, depth: 0 });

    while (frontier.length > 0) {
      await controlPoint();
      if (options.shouldStop?.() === true) {
        stoppedReason = "stopped";
        stopReasonDetail = "external stop requested";
        break;
      }
      const exhausted = budgetExhausted();
      if (exhausted !== null) {
        stoppedReason = "budget";
        stopReasonDetail = exhausted;
        emit({ type: "budget", message: `exploration stopped: ${exhausted}` });
        break;
      }

      const { stateId, depth } = frontier.pop()!; // bounded DFS (LIFO)

      const stateNode = kb.getNode(stateId);
      if (stateNode === undefined) continue;

      // State recovery: navigate back to the recorded URL when backtracking.
      if (currentFingerprint !== stateNode.fingerprint) {
        const recordedUrl = typeof stateNode.metadata?.["url"] === "string" ? (stateNode.metadata["url"] as string) : null;
        if (recordedUrl === null) {
          // Transient states (modals, inline errors) are not URL-addressable;
          // skipping recovery is expected and does NOT mean the state is stale.
          emit({ type: "skipped", message: `state ${stateId} is not recoverable (no URL recorded)` });
          continue;
        }
        const urlBefore = session.page.url();
        await session.navigate(recordedUrl, "load");
        let recovered = await settleCapture();
        let recoveredFp = fingerprintOf(recovered);
        if (recoveredFp.hash !== stateNode.fingerprint && urlBefore === recordedUrl) {
          // Navigating to the identical URL is a same-document no-op: an open
          // dialog/overlay can keep the DOM in a different state and the state
          // would be wrongly declared transient, losing its untried candidates.
          // A real reload restores the URL's canonical rendering (browser
          // storage — including authenticated sessions — survives it).
          emit({
            type: "state",
            message: `recovery for state ${stateId}: same-URL navigation did not restore the state — reloading ${recordedUrl}`,
          });
          await session.reload("load");
          recovered = await settleCapture();
          recoveredFp = fingerprintOf(recovered);
        }
        if (recoveredFp.hash !== stateNode.fingerprint) {
          // The URL now renders a different state. This is normal for transient
          // DOM states; genuine churn is detected by recordObservation instead.
          emit({ type: "skipped", message: `state ${stateId} could not be recovered via its URL (transient state)` });
          continue;
        }
        currentFingerprint = recoveredFp.hash;
      }
      currentStateId = stateId;

      const observation = await session.captureObservation();
      const candidates = collectCandidates(observation, safety, startOrigin, emit);

      let ordered = candidates;
      if (options.prioritize !== undefined) {
        // The reasoner may reorder — never introduce actions the algorithm did not observe.
        const byKey = new Map(candidates.map((candidate) => [candidate.key, candidate]));
        let suggestion: Array<{ key: string }> = [];
        try {
          suggestion = await options.prioritize({
            url: observation.url,
            title: observation.title,
            candidates: candidates.map((candidate) => ({
              key: candidate.key,
              role: candidate.role,
              name: candidate.name,
              testId: candidate.testId,
            })),
          });
        } catch (error) {
          // AI failure must never break exploration: fall back to the default order.
          emit({
            type: "error",
            message: `prioritizer failed, using deterministic order: ${error instanceof Error ? error.message : String(error)}`,
          });
        }
        const seen = new Set<string>();
        ordered = [];
        for (const item of suggestion) {
          const candidate = byKey.get(item.key);
          if (candidate !== undefined && !seen.has(candidate.key)) {
            seen.add(candidate.key);
            ordered.push(candidate);
          }
        }
        for (const candidate of candidates) {
          if (!seen.has(candidate.key)) ordered.push(candidate);
        }
      }

      for (const candidate of ordered) {
        await controlPoint();
        if (options.shouldStop?.() === true) {
          stoppedReason = "stopped";
          stopReasonDetail = "external stop requested";
          break;
        }
        const exhaustedInner = budgetExhausted();
        if (exhaustedInner !== null) {
          stoppedReason = "budget";
          stopReasonDetail = exhaustedInner;
          emit({ type: "budget", message: `exploration stopped: ${exhaustedInner}` });
          break;
        }

        const triedKey = `${currentStateId}|${candidate.actionFingerprint}`;
        if (tried.has(triedKey)) continue;
        tried.add(triedKey);

        const actionLabel = candidate.name ?? candidate.role ?? candidate.testId ?? candidate.key;
        const actionNode = kb.upsertNode({
          kind: "action",
          projectId,
          parentId: currentStateId,
          name: actionLabel,
          fingerprint: `action:${candidate.actionFingerprint}`,
          provenance: "observed",
          metadata: { role: candidate.role, testId: candidate.testId, stateId: currentStateId },
        }).node;
        kb.connectEdge({ projectId, fromId: currentStateId, toId: actionNode.id, kind: "contains", provenance: "observed" });

        const locator = session.locator(candidate.locator);
        let count = 0;
        try {
          count = await locator.count();
        } catch {
          count = 0;
        }
        if (count !== 1) {
          actionsSkipped += 1;
          emit({ type: "skipped", message: `action "${actionLabel}" skipped: locator resolved to ${count} elements (strict policy: never pick ambiguous)` });
          continue;
        }

        const networkBefore = networkCapture.entries.length;
        try {
          await locator.click({ timeout: 5_000 });
        } catch (error) {
          actionsSkipped += 1;
          emit({ type: "skipped", message: `action "${actionLabel}" failed: ${error instanceof Error ? error.message : String(error)}` });
          continue;
        }
        await session.page.waitForLoadState("domcontentloaded", { timeout: 5_000 }).catch(() => undefined);
        actionsExecuted += 1;
        emit({ type: "action", message: `executed action "${actionLabel}"`, action: actionLabel });

        const after = await settleCapture();
        const afterFp = fingerprintOf(after);
        recordEndpoints(networkCapture.entries.slice(networkBefore), currentStateId);
        const afterRecord = await recordObservation(after);
        kb.connectEdge({
          projectId,
          fromId: currentStateId,
          toId: afterRecord.stateId,
          kind: "transitions_to",
          provenance: "observed",
          metadata: { action: actionLabel, new: afterRecord.isNew },
        });
        emit({
          type: "transition",
          message: afterRecord.isNew
            ? `new state reached from "${actionLabel}": ${after.title || after.url}`
            : `"${actionLabel}" returned to a known state`,
          fingerprint: afterFp.hash,
        });

        if (afterRecord.isNew && depth + 1 <= budget.maxDepth && after.url === observation.url) {
          // Same-URL transient state (dialog, inline error): it can ONLY be
          // explored while the page shows it. Put it ABOVE the re-enqueued
          // current state so it is expanded immediately — otherwise it sinks
          // to the frontier bottom and, when popped, the page has moved on:
          // it is lost as "unrecoverable transient" together with its untried
          // candidates.
          frontier.push({ stateId, depth });
          frontier.push({ stateId: afterRecord.stateId, depth: depth + 1 });
        } else {
          if (afterRecord.isNew && depth + 1 <= budget.maxDepth) {
            frontier.push({ stateId: afterRecord.stateId, depth: depth + 1 });
          }
          // Re-enqueue the current state so its remaining sibling actions are
          // still tried (recovery navigates back to its recorded URL).
          frontier.push({ stateId, depth });
        }
        currentStateId = afterRecord.stateId;
        currentFingerprint = afterFp.hash;
        // One action per expansion: siblings are handled on re-pop.
        break;
      }
    }
  } catch (error) {
    if (controlError) throw error; // cooperative cancellation propagates to the job manager
    stoppedReason = "error";
    stopReasonDetail = error instanceof Error ? error.message : String(error);
    emit({ type: "error", message: `exploration error: ${stopReasonDetail}` });
  }

  return {
    statesVisited,
    actionsExecuted,
    actionsSkipped,
    endpointsObserved,
    staleDetected,
    durationMs: Date.now() - startedAt,
    stoppedReason,
    reason: stopReasonDetail,
    ...(loginOutcome !== undefined ? { login: loginOutcome } : {}),
  };
}
