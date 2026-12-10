import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ValidationError, nowIso } from "@sentinelqa/core";
import { isUniqueConstraintError } from "./_util.js";

/**
 * Test IR + reusable flow persistence (ADR-0003). The IR document is stored
 * verbatim as JSON (validated upstream by @sentinelqa/ir before it reaches
 * here); this repository only manages rows, review status and listing.
 */

export const TEST_STATUSES = ["draft", "approved", "archived"] as const;
export type TestStatus = (typeof TEST_STATUSES)[number];

export interface TestRecord {
  projectId: string;
  /** Test IR id (e.g. "REC-001"), unique per project. */
  id: string;
  suite: string;
  name: string;
  /** The Test IR document (source of truth). */
  ir: unknown;
  status: TestStatus;
  recordingId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTestInput {
  projectId: string;
  id: string;
  suite: string;
  name: string;
  ir: unknown;
  status?: TestStatus;
  recordingId?: string | null;
}

export interface UpdateTestInput {
  name?: string;
  ir?: unknown;
  status?: TestStatus;
  recordingId?: string | null;
}

export interface FlowRecord {
  projectId: string;
  id: string;
  name: string;
  /** The Flow IR document. */
  ir: unknown;
  createdAt: string;
  updatedAt: string;
}

export interface CreateFlowInput {
  projectId: string;
  id: string;
  name: string;
  ir: unknown;
}

export interface TestsRepository {
  createTest(input: CreateTestInput): TestRecord;
  getTest(projectId: string, id: string): TestRecord | undefined;
  listTests(projectId: string, filter?: { status?: TestStatus }): TestRecord[];
  updateTest(projectId: string, id: string, patch: UpdateTestInput): TestRecord | undefined;
  removeTest(projectId: string, id: string): boolean;
  createFlow(input: CreateFlowInput): FlowRecord;
  getFlow(projectId: string, id: string): FlowRecord | undefined;
  listFlows(projectId: string): FlowRecord[];
  removeFlow(projectId: string, id: string): boolean;
}

interface TestRow {
  project_id: string;
  id: string;
  suite: string;
  name: string;
  ir: string;
  status: string;
  recording_id: string | null;
  created_at: string;
  updated_at: string;
}

interface FlowRow {
  project_id: string;
  id: string;
  name: string;
  ir: string;
  created_at: string;
  updated_at: string;
}

const TEST_STATUS_SET = new Set<string>(TEST_STATUSES);

export function checkTestStatus(value: unknown): TestStatus {
  if (typeof value !== "string" || !TEST_STATUS_SET.has(value)) {
    throw new ValidationError(`Invalid test status: ${String(value)}`);
  }
  return value as TestStatus;
}

function toTestRecord(row: TestRow): TestRecord {
  return {
    projectId: row.project_id,
    id: row.id,
    suite: row.suite,
    name: row.name,
    ir: JSON.parse(row.ir) as unknown,
    status: row.status as TestStatus,
    recordingId: row.recording_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toFlowRecord(row: FlowRow): FlowRecord {
  return {
    projectId: row.project_id,
    id: row.id,
    name: row.name,
    ir: JSON.parse(row.ir) as unknown,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createTestsRepository(db: DatabaseSync): TestsRepository {
  function getTest(projectId: string, id: string): TestRecord | undefined {
    const row = db
      .prepare("SELECT * FROM tests WHERE project_id = ? AND id = ?")
      .get(projectId, id) as TestRow | undefined;
    return row === undefined ? undefined : toTestRecord(row);
  }

  function getFlow(projectId: string, id: string): FlowRecord | undefined {
    const row = db
      .prepare("SELECT * FROM flows WHERE project_id = ? AND id = ?")
      .get(projectId, id) as FlowRow | undefined;
    return row === undefined ? undefined : toFlowRecord(row);
  }

  return {
    getTest,
    getFlow,
    createTest(input) {
      if (input.id.trim().length === 0) throw new ValidationError("Test id must not be empty");
      const status = input.status ?? "draft";
      checkTestStatus(status);
      const timestamp = nowIso();
      try {
        db.prepare(
          `INSERT INTO tests (project_id, id, suite, name, ir, status, recording_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.projectId,
          input.id,
          input.suite,
          input.name,
          JSON.stringify(input.ir),
          status,
          input.recordingId ?? null,
          timestamp,
          timestamp,
        );
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ValidationError(`Test "${input.id}" already exists in this project`);
        }
        throw error;
      }
      return getTest(input.projectId, input.id)!;
    },
    listTests(projectId, filter) {
      const clauses = ["project_id = ?"];
      const values: SQLInputValue[] = [projectId];
      if (filter?.status !== undefined) {
        clauses.push("status = ?");
        values.push(checkTestStatus(filter.status));
      }
      const rows = db
        .prepare(`SELECT * FROM tests WHERE ${clauses.join(" AND ")} ORDER BY created_at, id`)
        .all(...values) as unknown as TestRow[];
      return rows.map(toTestRecord);
    },
    updateTest(projectId, id, patch) {
      const existing = getTest(projectId, id);
      if (existing === undefined) return undefined;
      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      if (patch.name !== undefined) {
        sets.push("name = ?");
        values.push(patch.name);
      }
      if (patch.ir !== undefined) {
        sets.push("ir = ?");
        values.push(JSON.stringify(patch.ir));
      }
      if (patch.status !== undefined) {
        sets.push("status = ?");
        values.push(checkTestStatus(patch.status));
      }
      if (patch.recordingId !== undefined) {
        sets.push("recording_id = ?");
        values.push(patch.recordingId);
      }
      if (sets.length === 0) return existing;
      sets.push("updated_at = ?");
      values.push(nowIso());
      values.push(projectId, id);
      db.prepare(`UPDATE tests SET ${sets.join(", ")} WHERE project_id = ? AND id = ?`).run(...values);
      return getTest(projectId, id);
    },
    removeTest(projectId, id) {
      const result = db.prepare("DELETE FROM tests WHERE project_id = ? AND id = ?").run(projectId, id);
      return Number(result.changes) > 0;
    },
    createFlow(input) {
      if (input.id.trim().length === 0) throw new ValidationError("Flow id must not be empty");
      const timestamp = nowIso();
      try {
        db.prepare(
          `INSERT INTO flows (project_id, id, name, ir, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(input.projectId, input.id, input.name, JSON.stringify(input.ir), timestamp, timestamp);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ValidationError(`Flow "${input.id}" already exists in this project`);
        }
        throw error;
      }
      return getFlow(input.projectId, input.id)!;
    },
    listFlows(projectId) {
      const rows = db
        .prepare("SELECT * FROM flows WHERE project_id = ? ORDER BY created_at, id")
        .all(projectId) as unknown as FlowRow[];
      return rows.map(toFlowRecord);
    },
    removeFlow(projectId, id) {
      const result = db.prepare("DELETE FROM flows WHERE project_id = ? AND id = ?").run(projectId, id);
      return Number(result.changes) > 0;
    },
  };
}
