import type { DatabaseSync } from "node:sqlite";
import { ValidationError } from "@sentinelqa/core";
import { createElementsRepository, createMaintenanceRepository, createTestsRepository } from "@sentinelqa/db";
import type { LocatedCandidate, LocatorPolicy } from "@sentinelqa/elements";
import { parseTestIr, type TestIr } from "@sentinelqa/ir";
import {
  assertProposalSafe,
  diagnoseFailure,
  proposeRepair,
  proposalIdentity,
  type DiagnosisEvidence,
  type MaintenanceDiagnosis,
  type RepairProposalDraft,
} from "@sentinelqa/maintenance";
import type { JobManager } from "@sentinelqa/runtime";
import { z } from "zod";

/**
 * The "maintenance" job handler (instructions §15, Phase 9): diagnoses failed
 * tests and creates REVIEWABLE repair proposals for the repairable
 * categories. It never applies anything — application/reversion go through
 * the maintenance lifecycle routes (human-approved).
 *
 * Failures are supplied by the caller (the execution pipeline runs the suite
 * and reports results); this job focuses on diagnosis + proposal creation.
 */

export const failureInputSchema = z.object({
  testId: z.string().min(1),
  error: z.string(),
  /** Element logical id involved (locator repairs); optional. */
  elementLogicalId: z.string().min(1).optional(),
  /** Run history for flakiness signals; optional. */
  previousRuns: z.array(z.object({ status: z.string(), at: z.string() })).optional(),
});

export const maintenanceParamsSchema = z.object({
  failures: z.array(failureInputSchema).min(1),
  /**
   * Candidate locators discovered by re-exploration, keyed by element logical
   * id. Consumed by locator_changed repairs; when absent for an element, no
   * locator proposal is produced (the diagnosis is still reported).
   */
  discoveredCandidates: z.record(z.string(), z.array(z.unknown())).optional(),
});
export type MaintenanceParams = z.infer<typeof maintenanceParamsSchema>;

export interface MaintenanceJobDeps {
  db: DatabaseSync;
  policy: LocatorPolicy;
}

interface DiagnosisReport {
  testId: string;
  category: string;
  confidence: number;
  explanation: string;
  repairable: boolean;
  proposalId: string | null;
}

export function registerMaintenanceHandler(manager: JobManager, deps: MaintenanceJobDeps): void {
  manager.registerHandler("maintenance", async (ctx) => {
    const parsed = maintenanceParamsSchema.safeParse(ctx.params);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid maintenance parameters (missing/invalid: ${paths})`);
    }
    if (ctx.projectId === null) {
      throw new ValidationError("Maintenance jobs require a projectId");
    }
    const params = parsed.data;
    const projectId = ctx.projectId;

    const maintenance = createMaintenanceRepository(deps.db);
    const elements = createElementsRepository(deps.db, deps.policy);
    const tests = createTestsRepository(deps.db);

    const discovered = new Map<string, LocatedCandidate[]>();
    if (params.discoveredCandidates !== undefined) {
      for (const [logicalId, candidates] of Object.entries(params.discoveredCandidates)) {
        discovered.set(logicalId, candidates as LocatedCandidate[]);
      }
    }

    const reports: DiagnosisReport[] = [];
    ctx.checkpoint();
    ctx.report({ maintenance: { phase: "diagnosing", failures: params.failures.length } });

    for (const failure of params.failures) {
      await ctx.checkpoint();
      const evidence: DiagnosisEvidence = {
        testId: failure.testId,
        error: failure.error,
        assertionFailure: false,
        locatorFailure: false,
        ...(failure.previousRuns !== undefined ? { previousRuns: failure.previousRuns } : {}),
      };
      const diagnosis: MaintenanceDiagnosis = diagnoseFailure(evidence);

      let proposalId: string | null = null;
      if (diagnosis.repairable) {
        const draft = buildRepairDraft(diagnosis, failure.elementLogicalId, discovered, {
          elements,
          tests,
          projectId,
          policy: deps.policy,
        });
        if (draft !== null) {
          // Safety invariant before persistence (defensive; proposeRepair
          // already guarantees it, but a proposal must never violate it).
          assertProposalSafe(draft);
          const identity = proposalIdentity();
          maintenance.createProposal({
            id: identity.id,
            projectId,
            testId: failure.testId,
            category: diagnosis.category,
            kind: draft.kind,
            elementLogicalId: draft.elementLogicalId,
            confidence: draft.confidence,
            diagnosis,
            original:
              draft.kind === "element_candidates" ? { candidates: draft.originalCandidates } : { ir: draft.originalIr },
            candidate:
              draft.kind === "element_candidates" ? { candidates: draft.candidateNewCandidates } : { ir: draft.candidateIr },
            changes: draft.changes,
            affectedTests: draft.affectedTests,
          });
          proposalId = identity.id;
        }
      }

      reports.push({
        testId: failure.testId,
        category: diagnosis.category,
        confidence: diagnosis.confidence,
        explanation: diagnosis.explanation,
        repairable: diagnosis.repairable,
        proposalId,
      });
    }

    ctx.report({ maintenance: { phase: "finished", diagnoses: reports } });
    ctx.log.info(
      { failures: params.failures.length, proposals: reports.filter((r) => r.proposalId !== null).length },
      "maintenance job finished",
    );
  });
}

interface RepairDeps {
  elements: ReturnType<typeof createElementsRepository>;
  tests: ReturnType<typeof createTestsRepository>;
  projectId: string;
  policy: LocatorPolicy;
}

/** Builds the repair draft for a repairable diagnosis (null when impossible). */
function buildRepairDraft(
  diagnosis: MaintenanceDiagnosis,
  elementLogicalId: string | undefined,
  discovered: Map<string, LocatedCandidate[]>,
  deps: RepairDeps,
): RepairProposalDraft | null {
  if (diagnosis.category === "locator_changed") {
    if (elementLogicalId === undefined) return null;
    const element = deps.elements.getByLogicalId(deps.projectId, elementLogicalId);
    if (element === undefined) return null;
    const discoveredCandidates = discovered.get(elementLogicalId);
    if (discoveredCandidates === undefined) return null;
    const ir = loadIr(deps.tests, deps.projectId, diagnosis.testId);
    if (ir === null) return null;
    return proposeRepair(diagnosis, {
      ir,
      element: { logicalId: element.logicalId, candidates: element.candidates },
      discoveredCandidates,
      policy: deps.policy,
    });
  }
  // timing
  const ir = loadIr(deps.tests, deps.projectId, diagnosis.testId);
  if (ir === null) return null;
  return proposeRepair(diagnosis, { ir, policy: deps.policy });
}

/** Loads + parses a test's IR (null when missing/invalid). */
function loadIr(tests: ReturnType<typeof createTestsRepository>, projectId: string, testId: string): TestIr | null {
  const record = tests.getTest(projectId, testId);
  if (record === undefined) return null;
  try {
    return parseTestIr(record.ir);
  } catch {
    return null;
  }
}
