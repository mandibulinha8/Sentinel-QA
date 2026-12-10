import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import { createDesignRepository, createProjectsRepository, migrate, openDatabase, type DesignRepository } from "./index.js";

/**
 * Design repository unit tests (migration 0008): requirement/test-case
 * upsert, approval lifecycle, and content-change resets approval to pending.
 */

function fresh(): { design: DesignRepository; projectId: string } {
  const db = openDatabase(":memory:");
  migrate(db);
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "P" });
  return { design: createDesignRepository(db), projectId: project.id };
}

const CASE = {
  id: "TC-001",
  title: "Valid login",
  description: "d",
  objective: "o",
  priority: "high",
  risk: "medium",
  testType: "functional",
  technique: "equivalence_partitioning",
  requirementIds: ["LOGIN-1"],
  preconditions: [],
  testData: [],
  steps: [{ order: 1, action: "a" }],
  expectedResults: [{ description: "ok", provenance: { source: "documented" } }],
  evidence: [],
  confidence: 0.8,
  dependencies: [],
  approvalStatus: "pending",
  oracleMode: "requirement",
};

describe("design repository — requirements", () => {
  it("inserts requirements as pending and reads them back", () => {
    const { design, projectId } = fresh();
    const record = design.upsertRequirement({ projectId, id: "LOGIN-1", title: "Login", description: "desc", source: "story" });
    expect(record.status).toBe("pending");
    expect(design.getRequirement(projectId, "LOGIN-1")).toEqual(record);
  });

  it("resets approval to pending when content changes", () => {
    const { design, projectId } = fresh();
    design.upsertRequirement({ projectId, id: "LOGIN-1", title: "Login", description: "desc", source: "story" });
    design.setRequirementStatus(projectId, "LOGIN-1", "approved");
    // Same content → approval preserved.
    const same = design.upsertRequirement({ projectId, id: "LOGIN-1", title: "Login", description: "desc", source: "story" });
    expect(same.status).toBe("approved");
    // Changed content → pending again.
    const changed = design.upsertRequirement({ projectId, id: "LOGIN-1", title: "Login v2", description: "desc", source: "story" });
    expect(changed.status).toBe("pending");
  });

  it("filters by status", () => {
    const { design, projectId } = fresh();
    design.upsertRequirement({ projectId, id: "A", title: "a", description: "d", source: "story" });
    design.upsertRequirement({ projectId, id: "B", title: "b", description: "d", source: "story" });
    design.setRequirementStatus(projectId, "B", "approved");
    expect(design.listRequirements(projectId)).toHaveLength(2);
    expect(design.listRequirements(projectId, { status: "approved" })).toHaveLength(1);
  });
});

describe("design repository — test cases", () => {
  it("inserts cases as pending and round-trips the document", () => {
    const { design, projectId } = fresh();
    const record = design.upsertTestCase({ projectId, id: "TC-001", title: "Valid login", testCase: CASE });
    expect(record.status).toBe("pending");
    const fetched = design.getTestCase(projectId, "TC-001");
    expect(fetched?.testCase).toEqual(CASE);
  });

  it("resets approval when the case document changes", () => {
    const { design, projectId } = fresh();
    design.upsertTestCase({ projectId, id: "TC-001", title: "Valid login", testCase: CASE });
    design.setTestCaseStatus(projectId, "TC-001", "approved");
    const same = design.upsertTestCase({ projectId, id: "TC-001", title: "Valid login", testCase: CASE });
    expect(same.status).toBe("approved");
    const changedDoc = { ...CASE, title: "Valid login (updated)" };
    const changed = design.upsertTestCase({ projectId, id: "TC-001", title: "Valid login (updated)", testCase: changedDoc });
    expect(changed.status).toBe("pending");
  });

  it("rejects invalid statuses", () => {
    const { design, projectId } = fresh();
    design.upsertTestCase({ projectId, id: "TC-001", title: "t", testCase: CASE });
    expect(() => design.setTestCaseStatus(projectId, "TC-001", "banana" as never)).toThrow(ValidationError);
  });

  it("removes cases and requirements", () => {
    const { design, projectId } = fresh();
    design.upsertTestCase({ projectId, id: "TC-001", title: "t", testCase: CASE });
    design.upsertRequirement({ projectId, id: "R-1", title: "r", description: "d", source: "story" });
    expect(design.removeTestCase(projectId, "TC-001")).toBe(true);
    expect(design.removeRequirement(projectId, "R-1")).toBe(true);
    expect(design.getTestCase(projectId, "TC-001")).toBeUndefined();
    expect(design.getRequirement(projectId, "R-1")).toBeUndefined();
  });
});
