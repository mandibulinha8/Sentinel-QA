import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import {
  createProjectsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
  type TestsRepository,
} from "./index.js";

/**
 * Tests/flows repository unit tests (migration 0007): CRUD, review status
 * lifecycle, per-project scoping and unique constraints.
 */

function fresh() {
  const db = openDatabase(":memory:");
  migrate(db);
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "P" });
  const other = projects.create({ name: "Q" });
  const tests = createTestsRepository(db);
  return { db, project, other, tests };
}

const MINIMAL_IR = {
  schemaVersion: "1",
  id: "REC-001",
  name: "Recorded login",
  suite: "recorded",
  requirements: [],
  priority: "medium",
  tags: ["recorded"],
  oracleMode: "characterization",
  variables: {},
  data: {},
  setup: [],
  steps: [{ kind: "navigate", target: "/login" }],
  teardown: [],
  metadata: { generatedBy: "recorder", recordingId: "rec_abc" },
};

describe("tests repository", () => {
  it("creates tests as draft by default and reads them back", () => {
    const { project, tests } = fresh();
    const record = tests.createTest({
      projectId: project.id,
      id: "REC-001",
      suite: "recorded",
      name: "Recorded login",
      ir: MINIMAL_IR,
      recordingId: "rec_abc",
    });
    expect(record.status).toBe("draft");
    expect(record.recordingId).toBe("rec_abc");
    expect(record.ir).toEqual(MINIMAL_IR);

    const fetched = tests.getTest(project.id, "REC-001");
    expect(fetched).toEqual(record);
  });

  it("scopes tests per project (same id allowed in another project)", () => {
    const { project, other, tests } = fresh();
    tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "n", ir: MINIMAL_IR });
    expect(() =>
      tests.createTest({ projectId: other.id, id: "REC-001", suite: "s", name: "n", ir: MINIMAL_IR }),
    ).not.toThrow();
    expect(tests.getTest(project.id, "REC-001")).toBeDefined();
    expect(tests.getTest(other.id, "REC-001")).toBeDefined();
  });

  it("rejects duplicate ids within a project", () => {
    const { project, tests } = fresh();
    tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "n", ir: MINIMAL_IR });
    expect(() => tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "n", ir: MINIMAL_IR })).toThrow(
      ValidationError,
    );
  });

  it("updates name, ir and status through the review lifecycle", () => {
    const { project, tests } = fresh();
    tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "old", ir: MINIMAL_IR });
    const approved = tests.updateTest(project.id, "REC-001", { status: "approved", name: "new" });
    expect(approved?.status).toBe("approved");
    expect(approved?.name).toBe("new");
    const updatedIr = { ...MINIMAL_IR, steps: [{ kind: "navigate", target: "/dashboard" }] };
    const irUpdated = tests.updateTest(project.id, "REC-001", { ir: updatedIr });
    expect(irUpdated?.ir).toEqual(updatedIr);
  });

  it("rejects invalid statuses", () => {
    const { project, tests } = fresh();
    tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "n", ir: MINIMAL_IR });
    expect(() => tests.updateTest(project.id, "REC-001", { status: "banana" as never })).toThrow(ValidationError);
  });

  it("lists by project with optional status filter", () => {
    const { project, other, tests } = fresh();
    tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "a", ir: MINIMAL_IR });
    tests.createTest({ projectId: project.id, id: "REC-002", suite: "s", name: "b", ir: MINIMAL_IR, status: "approved" });
    tests.createTest({ projectId: other.id, id: "REC-003", suite: "s", name: "c", ir: MINIMAL_IR });
    expect(tests.listTests(project.id)).toHaveLength(2);
    expect(tests.listTests(project.id, { status: "approved" })).toHaveLength(1);
    expect(tests.listTests(project.id, { status: "approved" })[0]!.id).toBe("REC-002");
  });

  it("removes tests", () => {
    const { project, tests } = fresh();
    tests.createTest({ projectId: project.id, id: "REC-001", suite: "s", name: "n", ir: MINIMAL_IR });
    expect(tests.removeTest(project.id, "REC-001")).toBe(true);
    expect(tests.getTest(project.id, "REC-001")).toBeUndefined();
    expect(tests.removeTest(project.id, "REC-001")).toBe(false);
  });
});

describe("flows repository", () => {
  const FLOW_IR = {
    id: "flow-abc123",
    name: "Add item",
    params: ["name"],
    steps: [{ kind: "fill", element: "items.name", value: "{{name}}" }],
  };

  it("creates, lists and removes flows per project", () => {
    const { project, other, tests } = fresh();
    const flow = tests.createFlow({ projectId: project.id, id: "flow-abc123", name: "Add item", ir: FLOW_IR });
    expect(flow.ir).toEqual(FLOW_IR);
    expect(tests.listFlows(project.id)).toHaveLength(1);
    expect(tests.listFlows(other.id)).toHaveLength(0);
    expect(tests.getFlow(project.id, "flow-abc123")).toEqual(flow);
    expect(tests.removeFlow(project.id, "flow-abc123")).toBe(true);
    expect(tests.listFlows(project.id)).toHaveLength(0);
  });

  it("rejects duplicate flow ids within a project", () => {
    const { project, tests } = fresh();
    tests.createFlow({ projectId: project.id, id: "flow-abc123", name: "n", ir: FLOW_IR });
    expect(() => tests.createFlow({ projectId: project.id, id: "flow-abc123", name: "n", ir: FLOW_IR })).toThrow(
      ValidationError,
    );
  });

  it("rejects empty ids", () => {
    const { project, tests } = fresh();
    expect(() => tests.createTest({ projectId: project.id, id: "  ", suite: "s", name: "n", ir: MINIMAL_IR })).toThrow(
      ValidationError,
    );
    expect(() => tests.createFlow({ projectId: project.id, id: "", name: "n", ir: FLOW_IR })).toThrow(ValidationError);
  });
});
