import { NotFoundError, ValidationError } from "@sentinelqa/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

/**
 * AI Test Designer routes (instructions §8, Phase 5): requirements and test
 * cases with their approval lifecycle. Designed content is always pending
 * until a QA explicitly approves it (§9: generated ≠ approved).
 */

const statusSchema = z.enum(["pending", "approved", "rejected"]);
type DesignStatusFilter = "pending" | "approved" | "rejected";

export function registerDesignRoutes(app: FastifyInstance, deps: ServerDeps): void {
  function requireDesign() {
    if (deps.design === undefined) {
      throw new ServiceUnavailableError("Design repository is not configured on this server");
    }
    return deps.design;
  }

  function requireProject(projectId: string): void {
    if (deps.projects.get(projectId) === undefined) {
      throw new NotFoundError(`Project ${projectId} not found`);
    }
  }

  function parseStatus(raw: unknown, label: string): DesignStatusFilter | undefined {
    if (typeof raw !== "string") return undefined;
    const parsed = statusSchema.safeParse(raw);
    if (!parsed.success) throw new ValidationError(`Invalid ${label} filter: ${raw}`);
    return parsed.data;
  }

  function parsePatch(body: unknown): DesignStatusFilter {
    const parsed = z.object({ status: statusSchema }).safeParse(body);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid patch (missing/invalid: ${paths})`);
    }
    return parsed.data.status;
  }

  /** Ingested requirements (traceability anchors). */
  app.get("/api/projects/:projectId/requirements", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const design = requireDesign();
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const status = parseStatus(raw["status"], "requirement status");
    return { items: design.listRequirements(projectId, status !== undefined ? { status } : {}) };
  });

  app.patch("/api/projects/:projectId/requirements/:requirementId", async (request) => {
    const { projectId, requirementId } = request.params as { projectId: string; requirementId: string };
    requireProject(projectId);
    const design = requireDesign();
    if (design.getRequirement(projectId, requirementId) === undefined) {
      throw new NotFoundError(`Requirement ${requirementId} not found`);
    }
    const status = parsePatch(request.body);
    const updated = design.setRequirementStatus(projectId, requirementId, status);
    if (updated === undefined) throw new NotFoundError(`Requirement ${requirementId} not found`);
    return updated;
  });

  /** Generated test cases (structured, with provenance + approval status). */
  app.get("/api/projects/:projectId/test-cases", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const design = requireDesign();
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const status = parseStatus(raw["status"], "test case status");
    return { items: design.listTestCases(projectId, status !== undefined ? { status } : {}) };
  });

  app.get("/api/projects/:projectId/test-cases/:caseId", async (request) => {
    const { projectId, caseId } = request.params as { projectId: string; caseId: string };
    requireProject(projectId);
    const design = requireDesign();
    const record = design.getTestCase(projectId, caseId);
    if (record === undefined) throw new NotFoundError(`Test case ${caseId} not found`);
    return record;
  });

  app.patch("/api/projects/:projectId/test-cases/:caseId", async (request) => {
    const { projectId, caseId } = request.params as { projectId: string; caseId: string };
    requireProject(projectId);
    const design = requireDesign();
    if (design.getTestCase(projectId, caseId) === undefined) {
      throw new NotFoundError(`Test case ${caseId} not found`);
    }
    const status = parsePatch(request.body);
    const updated = design.setTestCaseStatus(projectId, caseId, status);
    if (updated === undefined) throw new NotFoundError(`Test case ${caseId} not found`);
    return updated;
  });
}
