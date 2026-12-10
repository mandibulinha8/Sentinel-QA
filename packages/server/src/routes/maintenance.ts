import { ConflictError, NotFoundError, ValidationError } from "@sentinelqa/core";
import type { FastifyInstance } from "fastify";
import { canTransition, type ProposalStatus } from "@sentinelqa/maintenance";
import { parseTestIr } from "@sentinelqa/ir";
import type { LocatedCandidate } from "@sentinelqa/elements";
import type { RepairProposalRecord } from "@sentinelqa/db";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

/**
 * Intelligent Maintenance routes (instructions §15, Phase 9): review the
 * repair proposals and drive their lifecycle (approve / reject / apply /
 * revert). Applying a repair mutates the Element Registry candidates or the
 * Test IR (timeouts only); reverting restores the original state. The
 * original failure is never hidden and assertions are never touched.
 */

interface CandidatePayload {
  candidates: LocatedCandidate[];
}
interface TimingPayload {
  ir: unknown;
}

export function registerMaintenanceRoutes(app: FastifyInstance, deps: ServerDeps): void {
  function requireMaintenance() {
    if (deps.maintenance === undefined) {
      throw new ServiceUnavailableError("Maintenance repository is not configured on this server");
    }
    return deps.maintenance;
  }

  function requireProject(projectId: string): void {
    if (deps.projects.get(projectId) === undefined) {
      throw new NotFoundError(`Project ${projectId} not found`);
    }
  }

  function requireProposal(projectId: string, proposalId: string): RepairProposalRecord {
    const maintenance = requireMaintenance();
    const proposal = maintenance.getProposal(projectId, proposalId);
    if (proposal === undefined) throw new NotFoundError(`Repair proposal ${proposalId} not found`);
    return proposal;
  }

  /** Guards a lifecycle transition (409 when illegal). */
  function requireTransition(proposal: RepairProposalRecord, to: ProposalStatus): void {
    if (!canTransition(proposal.status, to)) {
      throw new ConflictError(`Cannot ${to} a proposal currently "${proposal.status}"`);
    }
  }

  /** Lists repair proposals (optionally filtered by status / test id). */
  app.get("/api/projects/:projectId/maintenance/proposals", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const maintenance = requireMaintenance();
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const filter: { status?: ProposalStatus; testId?: string } = {};
    if (typeof raw["status"] === "string") filter.status = raw["status"] as ProposalStatus;
    if (typeof raw["testId"] === "string") filter.testId = raw["testId"];
    return { items: maintenance.listProposals(projectId, filter) };
  });

  app.get("/api/projects/:projectId/maintenance/proposals/:proposalId", async (request) => {
    const { projectId, proposalId } = request.params as { projectId: string; proposalId: string };
    requireProject(projectId);
    return requireProposal(projectId, proposalId);
  });

  /** proposed → approved (a human accepts the proposal for application). */
  app.post("/api/projects/:projectId/maintenance/proposals/:proposalId/approve", async (request) => {
    const { projectId, proposalId } = request.params as { projectId: string; proposalId: string };
    requireProject(projectId);
    const maintenance = requireMaintenance();
    const proposal = requireProposal(projectId, proposalId);
    requireTransition(proposal, "approved");
    return maintenance.setProposalStatus(projectId, proposalId, "approved")!;
  });

  /** proposed/approved → rejected (a human declines the proposal). */
  app.post("/api/projects/:projectId/maintenance/proposals/:proposalId/reject", async (request) => {
    const { projectId, proposalId } = request.params as { projectId: string; proposalId: string };
    requireProject(projectId);
    const maintenance = requireMaintenance();
    const proposal = requireProposal(projectId, proposalId);
    requireTransition(proposal, "rejected");
    return maintenance.setProposalStatus(projectId, proposalId, "rejected")!;
  });

  /**
   * approved → applied: mutates the Element Registry candidates or the Test
   * IR (timeouts only) according to the proposal kind. Optional body
   * `{ validation }` records the validation outcome (e.g. after a re-run).
   */
  app.post("/api/projects/:projectId/maintenance/proposals/:proposalId/apply", async (request) => {
    const { projectId, proposalId } = request.params as { projectId: string; proposalId: string };
    requireProject(projectId);
    const maintenance = requireMaintenance();
    const proposal = requireProposal(projectId, proposalId);
    requireTransition(proposal, "applied");

    if (proposal.kind === "element_candidates") {
      if (deps.elements === undefined) throw new ServiceUnavailableError("Element registry is not configured");
      const element = deps.elements.getByLogicalId(projectId, proposal.elementLogicalId ?? "");
      if (element === undefined) throw new NotFoundError(`Element ${proposal.elementLogicalId} not found`);
      const candidate = proposal.candidate as CandidatePayload | null;
      if (candidate === null || !Array.isArray(candidate.candidates)) {
        throw new ValidationError("Proposal is missing the candidate locator set");
      }
      deps.elements.update(element.id, { candidates: candidate.candidates });
    } else {
      if (deps.tests === undefined) throw new ServiceUnavailableError("Tests repository is not configured");
      const test = deps.tests.getTest(projectId, proposal.testId);
      if (test === undefined) throw new NotFoundError(`Test ${proposal.testId} not found`);
      const candidate = proposal.candidate as TimingPayload | null;
      if (candidate === null || candidate.ir === undefined) {
        throw new ValidationError("Proposal is missing the corrected Test IR");
      }
      // Re-validate the corrected IR before persisting (must stay schema-valid).
      const ir = parseTestIr(candidate.ir);
      deps.tests.updateTest(projectId, proposal.testId, { ir });
    }

    const body = (request.body ?? {}) as { validation?: unknown };
    if (body.validation !== undefined) {
      maintenance.setProposalValidation(projectId, proposalId, body.validation);
    }
    return maintenance.setProposalStatus(projectId, proposalId, "applied")!;
  });

  /** applied → reverted: restores the original candidates / IR. */
  app.post("/api/projects/:projectId/maintenance/proposals/:proposalId/revert", async (request) => {
    const { projectId, proposalId } = request.params as { projectId: string; proposalId: string };
    requireProject(projectId);
    const maintenance = requireMaintenance();
    const proposal = requireProposal(projectId, proposalId);
    requireTransition(proposal, "reverted");

    if (proposal.kind === "element_candidates") {
      if (deps.elements === undefined) throw new ServiceUnavailableError("Element registry is not configured");
      const element = deps.elements.getByLogicalId(projectId, proposal.elementLogicalId ?? "");
      if (element === undefined) throw new NotFoundError(`Element ${proposal.elementLogicalId} not found`);
      const original = proposal.original as CandidatePayload | null;
      if (original === null || !Array.isArray(original.candidates)) {
        throw new ValidationError("Proposal is missing the original locator set");
      }
      deps.elements.update(element.id, { candidates: original.candidates });
    } else {
      if (deps.tests === undefined) throw new ServiceUnavailableError("Tests repository is not configured");
      const test = deps.tests.getTest(projectId, proposal.testId);
      if (test === undefined) throw new NotFoundError(`Test ${proposal.testId} not found`);
      const original = proposal.original as TimingPayload | null;
      if (original === null || original.ir === undefined) {
        throw new ValidationError("Proposal is missing the original Test IR");
      }
      deps.tests.updateTest(projectId, proposal.testId, { ir: original.ir });
    }
    void request;
    return maintenance.setProposalStatus(projectId, proposalId, "reverted")!;
  });
}
