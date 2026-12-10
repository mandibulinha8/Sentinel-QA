import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ConflictError, newId, nowIso } from "@sentinelqa/core";
import { isUniqueConstraintError } from "./_util.js";

/** Environments of a project (e.g. staging, production-like QA). */

export interface EnvironmentRecord {
  id: string;
  projectId: string;
  name: string;
  baseUrl: string;
  auth: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEnvironmentInput {
  projectId: string;
  name: string;
  baseUrl: string;
  auth?: Record<string, unknown> | null;
}

export interface UpdateEnvironmentInput {
  name?: string;
  baseUrl?: string;
  auth?: Record<string, unknown> | null;
}

interface EnvironmentRow {
  id: string;
  project_id: string;
  name: string;
  base_url: string;
  auth: string | null;
  created_at: string;
  updated_at: string;
}

function toRecord(row: EnvironmentRow): EnvironmentRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    name: row.name,
    baseUrl: row.base_url,
    auth: row.auth === null ? null : (JSON.parse(row.auth) as Record<string, unknown>),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface EnvironmentsRepository {
  create(input: CreateEnvironmentInput): EnvironmentRecord;
  get(id: string): EnvironmentRecord | undefined;
  listByProject(projectId: string): EnvironmentRecord[];
  update(id: string, patch: UpdateEnvironmentInput): EnvironmentRecord | undefined;
  remove(id: string): boolean;
}

export function createEnvironmentsRepository(db: DatabaseSync): EnvironmentsRepository {
  function get(id: string): EnvironmentRecord | undefined {
    const row = db.prepare("SELECT * FROM environments WHERE id = ?").get(id) as
      | EnvironmentRow
      | undefined;
    return row === undefined ? undefined : toRecord(row);
  }

  return {
    get,
    create(input) {
      const id = newId("env");
      const timestamp = nowIso();
      try {
        db.prepare(
          `INSERT INTO environments (id, project_id, name, base_url, auth, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.projectId,
          input.name.trim(),
          input.baseUrl,
          input.auth === undefined || input.auth === null ? null : JSON.stringify(input.auth),
          timestamp,
          timestamp,
        );
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictError(
            `Environment "${input.name}" already exists in project ${input.projectId}`,
            { cause: error },
          );
        }
        throw error;
      }
      return get(id)!;
    },
    listByProject(projectId) {
      const rows = db
        .prepare("SELECT * FROM environments WHERE project_id = ? ORDER BY name")
        .all(projectId) as unknown as EnvironmentRow[];
      return rows.map(toRecord);
    },
    update(id, patch) {
      const existing = get(id);
      if (existing === undefined) return undefined;

      const sets: string[] = [];
      const values: SQLInputValue[] = [];
      if (patch.name !== undefined) {
        sets.push("name = ?");
        values.push(patch.name.trim());
      }
      if (patch.baseUrl !== undefined) {
        sets.push("base_url = ?");
        values.push(patch.baseUrl);
      }
      if (patch.auth !== undefined) {
        sets.push("auth = ?");
        values.push(patch.auth === null ? null : JSON.stringify(patch.auth));
      }
      if (sets.length === 0) return existing;

      sets.push("updated_at = ?");
      values.push(nowIso());
      values.push(id);
      try {
        db.prepare(`UPDATE environments SET ${sets.join(", ")} WHERE id = ?`).run(...values);
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new ConflictError(`Environment name already exists in this project`, { cause: error });
        }
        throw error;
      }
      return get(id);
    },
    remove(id) {
      const result = db.prepare("DELETE FROM environments WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
  };
}