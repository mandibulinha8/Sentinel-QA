import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import {
  createMaintenanceRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
  type MaintenanceRepository,
} from "./index.js";

/**
 * Maintenance repository unit tests (migration 0009): repair proposal
 * persistence, lifecycle status transitions and validation storage.
 */

function fresh(): { maintenance: MaintenanceRepository; projectId: string } {
  const db = openDatabase(":memory:");
  migrate(db);
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "P" });
  return { maintenance: createMaintenanceRepository(db), projectId: project.id };
}

function proposalInput(overrides: Record<string, unknown> = {}): Parameters<MaintenanceRepository["createProposal"]>[0] {
  return {
    id: "prop_1",
    projectId: "",
    testId: "TC-001",
    category: "locator_changed",
    kind: "element_candidates",
    elementLogicalId: "login.submit",
    confidence: 0.8,
    diagnosis: { category: "locator_changed", confidence: 0.8, explanation: "locator changed" },
    original: { logicalId: "login.submit", candidates: [{ candidate: { strategy: "testid", value: "old" }, meta: { rank: 0 } }] },
    candidate: { candidates: [{ candidate: { strategy: "testid", value: "new" }, meta: { rank: 1 } }] },
    changes: [{ path: "candidates", before: ["old"], after: ["new"] }],
    affectedTests: ["TC-001"],
    ...overrides,
  } as Parameters<MaintenanceRepository["createProposal"]>[0];
}

describe("maintenance repository — proposals", () => {
  it("creates a proposal as 'proposed' and reads it back", () => {
    const { maintenance, projectId } = fresh();
    const record = maintenance.createProposal(proposalInput({ projectId }));
    expect(record.status).toBe("proposed");
    expect(record.kind).toBe("element_candidates");
    expect(record.validation).toBeNull();
    const fetched = maintenance.getProposal(projectId, "prop_1");
    expect(fetched).toEqual(record);
    // JSON payloads survive the round trip.
    expect((fetched!.original as { candidates: unknown[] }).candidates).toHaveLength(1);
  });

  it("rejects duplicate proposal ids", () => {
    const { maintenance, projectId } = fresh();
    maintenance.createProposal(proposalInput({ projectId }));
    expect(() => maintenance.createProposal(proposalInput({ projectId }))).toThrow(ValidationError);
  });

  it("rejects an unknown repair kind", () => {
    const { maintenance, projectId } = fresh();
    expect(() => maintenance.createProposal(proposalInput({ projectId, kind: "nonsense" as never }))).toThrow(ValidationError);
  });

  it("transitions the lifecycle status", () => {
    const { maintenance, projectId } = fresh();
    maintenance.createProposal(proposalInput({ projectId }));
    expect(maintenance.setProposalStatus(projectId, "prop_1", "approved")!.status).toBe("approved");
    expect(maintenance.setProposalStatus(projectId, "prop_1", "applied")!.status).toBe("applied");
    expect(maintenance.setProposalStatus(projectId, "prop_1", "reverted")!.status).toBe("reverted");
  });

  it("rejects an unknown status", () => {
    const { maintenance, projectId } = fresh();
    maintenance.createProposal(proposalInput({ projectId }));
    expect(() => maintenance.setProposalStatus(projectId, "prop_1", "bogus" as never)).toThrow(ValidationError);
  });

  it("stores and clears the validation outcome", () => {
    const { maintenance, projectId } = fresh();
    maintenance.createProposal(proposalInput({ projectId }));
    maintenance.setProposalValidation(projectId, "prop_1", { validated: true, passed: true, details: "green" });
    expect(maintenance.getProposal(projectId, "prop_1")!.validation).toEqual({ validated: true, passed: true, details: "green" });
    maintenance.setProposalValidation(projectId, "prop_1", null);
    expect(maintenance.getProposal(projectId, "prop_1")!.validation).toBeNull();
  });

  it("filters by status and test id", () => {
    const { maintenance, projectId } = fresh();
    maintenance.createProposal(proposalInput({ projectId, id: "prop_a", testId: "TC-001" }));
    maintenance.createProposal(proposalInput({ projectId, id: "prop_b", testId: "TC-002", kind: "test_timing", original: null, candidate: null }));
    maintenance.setProposalStatus(projectId, "prop_a", "approved");
    expect(maintenance.listProposals(projectId)).toHaveLength(2);
    expect(maintenance.listProposals(projectId, { status: "approved" })).toHaveLength(1);
    expect(maintenance.listProposals(projectId, { testId: "TC-002" })).toHaveLength(1);
  });

  it("removes a proposal", () => {
    const { maintenance, projectId } = fresh();
    maintenance.createProposal(proposalInput({ projectId }));
    expect(maintenance.removeProposal(projectId, "prop_1")).toBe(true);
    expect(maintenance.getProposal(projectId, "prop_1")).toBeUndefined();
    expect(maintenance.removeProposal(projectId, "prop_1")).toBe(false);
  });
});
