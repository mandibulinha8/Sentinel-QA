import type { DatabaseSync } from "node:sqlite";
import { ValidationError } from "@sentinelqa/core";
import { BrowserEngine, type RecordedElement } from "@sentinelqa/browser";
import { createElementsRepository, createTestsRepository } from "@sentinelqa/db";
import { candidateKey, locatedCandidateSchema, type LocatedCandidate, type LocatorPolicy, type StructuralContext } from "@sentinelqa/elements";
import { createKbRepository } from "@sentinelqa/kb";
import { RecorderSession, convertRecording, type ConversionResult, type RecordedAction } from "@sentinelqa/recorder";
import type { JobManager } from "@sentinelqa/runtime";
import { z } from "zod";

/**
 * The "record" job handler (instructions §12, Phase 4): owns a live
 * RecorderSession, streams every recorded action as a job event, and on stop
 * converts the recording to Test IR, registers elements (registry + KB with
 * evidence) and persists the test (draft) and any detected reusable flows.
 *
 * Interaction model: the QA drives the recorded page through the bounded
 * interaction channel (`performRecordingInteraction` — testid selectors only,
 * same-origin navigation only; no arbitrary JS/CSS). This keeps recording
 * deterministic and testable through the real HTTP API while the in-page
 * recorder does the semantic identification.
 */

export const recordingParamsSchema = z.object({
  startUrl: z.string().min(1),
  testName: z.string().min(1),
  /** Test IR id; generated when absent. */
  testId: z.string().min(1).optional(),
  /** Suite folder name; defaults to "recorded". */
  suite: z.string().min(1).optional(),
  /** Namespace prefix for logical ids derived without a testid. */
  namespace: z.string().min(1).optional(),
  /** Recording auto-finalizes after this duration (default 10 minutes). */
  maxDurationMs: z.number().int().positive().max(3_600_000).optional(),
});
export type RecordingParams = z.infer<typeof recordingParamsSchema>;

export interface RecordingJobDeps {
  db: DatabaseSync;
  policy: LocatorPolicy;
  headless?: boolean;
  artifactsDir?: string;
}

/** Default recording window when the job does not specify one. */
const DEFAULT_MAX_DURATION_MS = 600_000;
/** Poll interval of the wait loop (checkpoint granularity). */
const POLL_MS = 150;

// ---------------------------------------------------------------------------
// Active recording registry (single process; routes reach the live session)
// ---------------------------------------------------------------------------

export interface ActiveRecording {
  readonly jobId: string;
  readonly projectId: string;
  readonly recorder: RecorderSession;
  readonly startUrl: string;
  stopRequested: boolean;
}

const activeRecordings = new Map<string, ActiveRecording>();

export function getActiveRecording(jobId: string): ActiveRecording | undefined {
  return activeRecordings.get(jobId);
}

/** Requests a graceful stop; true when a recording was active for this job. */
export function stopRecording(jobId: string): boolean {
  const active = activeRecordings.get(jobId);
  if (active === undefined) return false;
  active.stopRequested = true;
  return true;
}

// ---------------------------------------------------------------------------
// Bounded interaction channel
// ---------------------------------------------------------------------------

const TESTID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export const recordingInteractionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), testId: z.string().min(1) }),
  z.object({ kind: z.literal("fill"), testId: z.string().min(1), value: z.string() }),
  z.object({ kind: z.literal("select"), testId: z.string().min(1), value: z.string() }),
  z.object({ kind: z.literal("check"), testId: z.string().min(1), checked: z.boolean() }),
  z.object({ kind: z.literal("goto"), url: z.string().min(1) }),
]);
export type RecordingInteraction = z.infer<typeof recordingInteractionSchema>;

/** Settling delay after each interaction so transitions are recorded. */
const INTERACTION_SETTLE_MS = 200;
const INTERACTION_WAIT_TIMEOUT_MS = 10_000;

function assertTestId(testId: string): void {
  if (!TESTID_PATTERN.test(testId)) {
    throw new ValidationError(`Invalid testId "${testId}": expected [A-Za-z0-9._:-]`);
  }
}

function assertSameOrigin(startUrl: string, url: string): URL {
  let target: URL;
  let base: URL;
  try {
    target = new URL(url, startUrl);
    base = new URL(startUrl);
  } catch {
    throw new ValidationError(`Invalid URL "${url}"`);
  }
  if (target.origin !== base.origin) {
    throw new ValidationError("Recording navigation must stay on the start origin");
  }
  return target;
}

/**
 * Executes one QA interaction on the live recorded page. Bounded by design:
 * only testid-targeted actions and same-origin navigation — never arbitrary
 * selectors or page code (ADR-0007 spirit: no injection surface).
 */
export async function performRecordingInteraction(jobId: string, raw: unknown): Promise<void> {
  const active = activeRecordings.get(jobId);
  if (active === undefined) {
    throw new ValidationError(`No active recording for job ${jobId}`);
  }
  const parsed = recordingInteractionSchema.safeParse(raw);
  if (!parsed.success) {
    const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
    throw new ValidationError(`Invalid recording interaction (missing/invalid: ${paths})`);
  }
  const interaction = parsed.data;
  const page = active.recorder.page;

  if (interaction.kind === "goto") {
    const target = assertSameOrigin(active.startUrl, interaction.url);
    await page.goto(target.toString(), { waitUntil: "domcontentloaded" });
  } else {
    assertTestId(interaction.testId);
    const locator = page.locator(`[data-testid="${interaction.testId}"]`);
    await locator.first().waitFor({ state: "visible", timeout: INTERACTION_WAIT_TIMEOUT_MS });
    switch (interaction.kind) {
      case "click":
        await locator.first().click();
        break;
      case "fill":
        await locator.first().fill(interaction.value);
        break;
      case "select":
        await locator.first().selectOption(interaction.value);
        break;
      case "check":
        if (interaction.checked) await locator.first().check();
        else await locator.first().uncheck();
        break;
    }
  }
  // Let the app settle (and the in-page recorder deliver events) before the
  // next interaction or the stop transition is captured.
  await page.waitForLoadState("domcontentloaded").catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, INTERACTION_SETTLE_MS));
}

// ---------------------------------------------------------------------------
// Persistence of a finished recording
// ---------------------------------------------------------------------------

interface PersistedRecording {
  testId: string;
  testStatus: "draft";
  flows: string[];
  elementsCreated: number;
  elementsUpdated: number;
  diagnostics: string[];
}

function defaultTestId(): string {
  return `REC-${Date.now().toString(36).toUpperCase()}`;
}

function structuralContextOf(element: RecordedElement): StructuralContext {
  return {
    tag: element.tag,
    ...(element.type !== null ? { type: element.type } : {}),
    ...(element.text !== null ? { textContent: element.text } : {}),
    ...(element.placeholder !== null ? { placeholder: element.placeholder } : {}),
    ...(Object.keys(element.attributes).length > 0 ? { attributes: element.attributes } : {}),
  };
}

/** One element to register: semantic evidence joined with its locator proposal. */
interface ElementRegistration {
  logicalId: string;
  element: RecordedElement;
  url: string | null;
  candidates: LocatedCandidate[];
}

function joinEvidence(result: ConversionResult): ElementRegistration[] {
  // ElementInput.candidates is typed `unknown` at the compiler boundary but
  // convertRecording always fills it with LocatedCandidate[]; re-validate.
  const candidatesByLogicalId = new Map<string, LocatedCandidate[]>(
    result.elements.map((input) => [
      input.logicalId,
      z.array(locatedCandidateSchema).parse(input.candidates ?? []),
    ]),
  );
  return result.elementEvidence.map((item) => ({
    logicalId: item.logicalId,
    element: item.element,
    url: item.url,
    candidates: candidatesByLogicalId.get(item.logicalId) ?? [],
  }));
}

/**
 * Registers recorded elements in the Element Registry (ADR-0006) and mirrors
 * them into the Knowledge Graph (§12): element nodes with their semantic
 * evidence, connected to page nodes of the URLs they were seen on.
 */
function persistElements(
  projectId: string,
  recordingId: string,
  registrations: ElementRegistration[],
  elementsRepo: ReturnType<typeof createElementsRepository>,
  kb: ReturnType<typeof createKbRepository> | undefined,
): { created: number; updated: number } {
  let created = 0;
  let updated = 0;
  const pageNodeIds = new Map<string, string>();

  for (const reg of registrations) {
    const el = reg.element;
    const existing = elementsRepo.getByLogicalId(projectId, reg.logicalId);
    if (existing === undefined) {
      elementsRepo.create({
        projectId,
        logicalId: reg.logicalId,
        description: el.accessibleName ?? el.name ?? reg.logicalId,
        role: el.role,
        accessibleName: el.accessibleName,
        structuralContext: structuralContextOf(el),
        attributes: el.attributes,
        candidates: reg.candidates,
      });
      created += 1;
    } else {
      // Refresh recorder-sourced candidates; keep manual/maintenance ones.
      const kept = existing.candidates.filter((located) => located.meta.source !== "recorder");
      const merged = [...kept];
      const seen = new Set(kept.map((located) => candidateKey(located.candidate)));
      for (const located of reg.candidates) {
        const key = candidateKey(located.candidate);
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(located);
        }
      }
      elementsRepo.update(existing.id, {
        description: el.accessibleName ?? el.name ?? reg.logicalId,
        role: el.role,
        accessibleName: el.accessibleName,
        structuralContext: structuralContextOf(el),
        candidates: merged,
      });
      updated += 1;
    }

    // KB mirror: element node + page node + contains edge (§12).
    if (kb !== undefined) {
      const elementNode = kb.upsertNode({
        kind: "element",
        projectId,
        name: reg.logicalId,
        fingerprint: `recorder-element:${reg.logicalId}`,
        metadata: {
          recordingId,
          url: reg.url,
          role: el.role,
          accessibleName: el.accessibleName,
          testId: el.testId,
        },
        provenance: "observed",
      });
      if (reg.url !== null) {
        let pageNodeId = pageNodeIds.get(reg.url);
        if (pageNodeId === undefined) {
          const urlPattern = normalizeUrlPattern(reg.url);
          const existingPages = kb.findByUrlPattern(projectId, "page", urlPattern);
          if (existingPages.length > 0) {
            pageNodeId = existingPages[0]!.id;
          } else {
            const pageNode = kb.upsertNode({
              kind: "page",
              projectId,
              name: urlPattern,
              urlPattern,
              fingerprint: `recorder-page:${urlPattern}`,
              metadata: { recordingId },
              provenance: "observed",
            });
            pageNodeId = pageNode.node.id;
          }
          pageNodeIds.set(reg.url, pageNodeId);
        }
        kb.connectEdge({
          projectId,
          fromId: pageNodeId,
          toId: elementNode.node.id,
          kind: "contains",
          provenance: "observed",
          metadata: { recordingId },
        });
      }
    }
  }
  return { created, updated };
}

function normalizeUrlPattern(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}${parsed.hash === "" ? "" : parsed.hash}`;
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------
// Handler registration
// ---------------------------------------------------------------------------

export function registerRecordingHandler(manager: JobManager, deps: RecordingJobDeps): void {
  manager.registerHandler("record", async (ctx) => {
    const parsed = recordingParamsSchema.safeParse(ctx.params);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid recording parameters (missing/invalid: ${paths})`);
    }
    if (ctx.projectId === null) {
      throw new ValidationError("Recording jobs require a projectId");
    }
    const params = parsed.data;
    const projectId = ctx.projectId;

    const elementsRepo = createElementsRepository(deps.db, deps.policy);
    const testsRepo = createTestsRepository(deps.db);
    const kb = createKbRepository(deps.db);

    const engine = await BrowserEngine.create({
      headless: deps.headless ?? true,
      ...(deps.artifactsDir !== undefined ? { artifactsDir: deps.artifactsDir } : {}),
    });

    const recorder = await RecorderSession.create(engine, {
      projectId,
      startUrl: params.startUrl,
      ...(params.namespace !== undefined ? { namespace: params.namespace } : {}),
      onAction: (action: RecordedAction) => ctx.report({ recording: { action } }),
    });

    const active: ActiveRecording = {
      jobId: ctx.jobId,
      projectId,
      recorder,
      startUrl: params.startUrl,
      stopRequested: false,
    };
    activeRecordings.set(ctx.jobId, active);
    ctx.log.info({ startUrl: params.startUrl, recordingId: recorder.recordingId }, "recording job started");

    try {
      // Wait for stop request, deadline, or cancellation (via checkpoint).
      const deadline = Date.now() + (params.maxDurationMs ?? DEFAULT_MAX_DURATION_MS);
      while (!active.stopRequested && Date.now() < deadline) {
        await ctx.checkpoint();
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
      const stoppedBy = active.stopRequested ? "requested" : "timeout";

      const recording = await recorder.stop();
      const testId = params.testId ?? defaultTestId();
      const result = convertRecording({
        testId,
        testName: params.testName,
        suite: params.suite ?? "recorded",
        recording,
        correlationId: ctx.correlationId,
      });

      // Register elements (registry + KB mirror).
      const { created, updated } = persistElements(projectId, recording.recordingId, joinEvidence(result), elementsRepo, kb);

      // Persist the test as draft (review lifecycle: observed ≠ approved).
      testsRepo.createTest({
        projectId,
        id: testId,
        suite: result.test.suite,
        name: result.test.name,
        ir: result.test,
        status: "draft",
        recordingId: recording.recordingId,
      });

      // Persist detected reusable flows (replace same-id flows from re-recording).
      const flowIds: string[] = [];
      for (const flow of result.flows) {
        if (testsRepo.getFlow(projectId, flow.id) !== undefined) {
          testsRepo.removeFlow(projectId, flow.id);
        }
        testsRepo.createFlow({ projectId, id: flow.id, name: flow.name, ir: flow });
        flowIds.push(flow.id);
      }

      const persisted: PersistedRecording = {
        testId,
        testStatus: "draft",
        flows: flowIds,
        elementsCreated: created,
        elementsUpdated: updated,
        diagnostics: result.diagnostics,
      };
      ctx.report({
        recording: {
          finished: true,
          stoppedBy,
          recordingId: recording.recordingId,
          actionCount: recording.actions.length,
          persisted,
          test: result.test,
          elements: result.elements,
          flows: result.flows,
        },
      });
      ctx.log.info({ testId, flows: flowIds.length, elementsCreated: created }, "recording job finished");
    } finally {
      activeRecordings.delete(ctx.jobId);
      await engine.close().catch(() => undefined);
    }
  });
}
