import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ValidationError, nowIso } from "@sentinelqa/core";
import { isUniqueConstraintError } from "./_util.js";

/**
 * AI Test Designer persistence (instructions §8, Phase 5): ingested
 * requirements and generated test cases, each with an approval lifecycle.
 * Re-designing resets a case/requirement to `pending` when its content
 * changes (generated content is never implicitly approved).
 */

export const DESIGN_STATUSES = ["pending", "approved", "rejected"] as const;
export type DesignStatus = (typeof DESIGN_STATUSES)[number];

const DESIGN_STATUS_SET = new Set<string>(DESIGN_STATUSES);

export function checkDesignStatus(value: unknown): DesignStatus {
  if (typeof value !== "string" || !DESIGN_STATUS_SET.has(value)) {
    throw new ValidationError(`Invalid design status: ${String(value)}`);
  }
  return value as DesignStatus;
}

export interface RequirementRecord {
  projectId: string;
  id: string;
  title: string;
  description: string;
  source: string;
  status: DesignStatus;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertRequirementInput {
  projectId: string;
  id: string;
  title: string;
  description: string;
  source: string;
}

export interface TestCaseRecord {
  projectId: string;
  id: string;
  title: string;
  /** The full TestCase document (structured, provenance included). */
  testCase: unknown;
  status: DesignStatus;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertTestCaseInput {
  projectId: string;
  id: string;
  title: string;
  testCase: unknown;
}

export interface DesignRepository {
  upsertRequirement(input: UpsertRequirementInput): RequirementRecord;
  getRequirement(projectId: string, id: string): RequirementRecord | undefined;
  listRequirements(projectId: string, filter?: { status?: DesignStatus }): RequirementRecord[];
  setRequirementStatus(projectId: string, id: string, status: DesignStatus): RequirementRecord | undefined;
  removeRequirement(projectId: string, id: string): boolean;
  upsertTestCase(input: UpsertTestCaseInput): TestCaseRecord;
  getTestCase(projectId: string, id: string): TestCaseRecord | undefined;
  listTestCases(projectId: string, filter?: { status?: DesignStatus }): TestCaseRecord[];
  setTestCaseStatus(projectId: string, id: string, status: DesignStatus): TestCaseRecord | undefined;
  removeTestCase(projectId: string, id: string): boolean;
}

interface RequirementRow {
  project_id: string;
  id: string;
  title: string;
  description: string;
  source: string;
  status: string;
  created_at: string;
  updated_at: string;
}

interface TestCaseRow {
  project_id: string;
  id: string;
  title: string;
  case_json: string;
  status: string;
  created_at: string;
  updated_at: string;
}

function toRequirementRecord(row: RequirementRow): RequirementRecord {
  return {
    projectId: row.project_id,
    id: row.id,
    title: row.title,
    description: row.description,
    source: row.source,
    status: row.status as DesignStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toTestCaseRecord(row: TestCaseRow): TestCaseRecord {
  return {
    projectId: row.project_id,
    id: row.id,
    title: row.title,
    testCase: JSON.parse(row.case_json) as unknown,
    status: row.status as DesignStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createDesignRepository(db: DatabaseSync): DesignRepository {
  function getRequirement(projectId: string, id: string): RequirementRecord | undefined {
    const row = db
      .prepare("SELECT * FROM requirements WHERE project_id = ? AND id = ?")
      .get(projectId, id) as RequirementRow | undefined;
    return row === undefined ? undefined : toRequirementRecord(row);
  }

  function getTestCase(projectId: string, id: string): TestCaseRecord | undefined {
    const row = db
      .prepare("SELECT * FROM test_cases WHERE project_id = ? AND id = ?")
      .get(projectId, id) as TestCaseRow | undefined;
    return row === undefined ? undefined : toTestCaseRecord(row);
  }

  return {
    getRequirement,
    getTestCase,
    upsertRequirement(input) {
      if (input.id.trim().length === 0) throw new ValidationError("Requirement id must not be empty");
      const existing = getRequirement(input.projectId, input.id);
      if (existing !== undefined) {
        // Content changed → approval resets to pending.
        const status: DesignStatus =
          existing.title !== input.title || existing.description !== input.description || existing.source !== input.source
            ? "pending"
            : existing.status;
        db.prepare("UPDATE requirements SET title = ?, description = ?, source = ?, status = ?, updated_at = ? WHERE project_id = ? AND id = ?").run(
          input.title,
          input.description,
          input.source,
          status,
          nowIso(),
          input.projectId,
          input.id,
        );
        return getRequirement(input.projectId, input.id)!;
      }
      const timestamp = nowIso();
      try {
        db.prepare(
          "INSERT INTO requirements (project_id, id, title, description, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
        ).run(input.projectId, input.id, input.title, input.description, input.source, timestamp, timestamp);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ValidationError(`Requirement "${input.id}" already exists in this project`);
        }
        throw error;
      }
      return getRequirement(input.projectId, input.id)!;
    },
    listRequirements(projectId, filter) {
      const clauses = ["project_id = ?"];
      const values: SQLInputValue[] = [projectId];
      if (filter?.status !== undefined) {
        clauses.push("status = ?");
        values.push(checkDesignStatus(filter.status));
      }
      const rows = db
        .prepare(`SELECT * FROM requirements WHERE ${clauses.join(" AND ")} ORDER BY created_at, id`)
        .all(...values) as unknown as RequirementRow[];
      return rows.map(toRequirementRecord);
    },
    setRequirementStatus(projectId, id, status) {
      checkDesignStatus(status);
      const existing = getRequirement(projectId, id);
      if (existing === undefined) return undefined;
      db.prepare("UPDATE requirements SET status = ?, updated_at = ? WHERE project_id = ? AND id = ?").run(
        status,
        nowIso(),
        projectId,
        id,
      );
      return getRequirement(projectId, id);
    },
    removeRequirement(projectId, id) {
      const result = db.prepare("DELETE FROM requirements WHERE project_id = ? AND id = ?").run(projectId, id);
      return Number(result.changes) > 0;
    },
    upsertTestCase(input) {
      if (input.id.trim().length === 0) throw new ValidationError("Test case id must not be empty");
      const existing = getTestCase(input.projectId, input.id);
      if (existing !== undefined) {
        // Content changed → approval resets to pending (never implicitly approved).
        const contentChanged =
          existing.title !== input.title || JSON.stringify(existing.testCase) !== JSON.stringify(input.testCase);
        const status: DesignStatus = contentChanged ? "pending" : existing.status;
        db.prepare("UPDATE test_cases SET title = ?, case_json = ?, status = ?, updated_at = ? WHERE project_id = ? AND id = ?").run(
          input.title,
          JSON.stringify(input.testCase),
          status,
          nowIso(),
          input.projectId,
          input.id,
        );
        return getTestCase(input.projectId, input.id)!;
      }
      const timestamp = nowIso();
      try {
        db.prepare(
          "INSERT INTO test_cases (project_id, id, title, case_json, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
        ).run(input.projectId, input.id, input.title, JSON.stringify(input.testCase), timestamp, timestamp);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ValidationError(`Test case "${input.id}" already exists in this project`);
        }
        throw error;
      }
      return getTestCase(input.projectId, input.id)!;
    },
    listTestCases(projectId, filter) {
      const clauses = ["project_id = ?"];
      const values: SQLInputValue[] = [projectId];
      if (filter?.status !== undefined) {
        clauses.push("status = ?");
        values.push(checkDesignStatus(filter.status));
      }
      const rows = db
        .prepare(`SELECT * FROM test_cases WHERE ${clauses.join(" AND ")} ORDER BY created_at, id`)
        .all(...values) as unknown as TestCaseRow[];
      return rows.map(toTestCaseRecord);
    },
    setTestCaseStatus(projectId, id, status) {
      checkDesignStatus(status);
      const existing = getTestCase(projectId, id);
      if (existing === undefined) return undefined;
      db.prepare("UPDATE test_cases SET status = ?, updated_at = ? WHERE project_id = ? AND id = ?").run(
        status,
        nowIso(),
        projectId,
        id,
      );
      return getTestCase(projectId, id);
    },
    removeTestCase(projectId, id) {
      const result = db.prepare("DELETE FROM test_cases WHERE project_id = ? AND id = ?").run(projectId, id);
      return Number(result.changes) > 0;
    },
  };
}
