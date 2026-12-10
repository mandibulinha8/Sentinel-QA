import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { newId, nowIso } from "@sentinelqa/core";

/** Applications under test (projects). */

export interface ProjectRecord {
  id: string;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  name: string;
  description?: string | null;
  config?: Record<string, unknown>;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string | null;
  config?: Record<string, unknown>;
}

interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  config: string;
  created_at: string;
  updated_at: string;
}

function toRecord(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    config: JSON.parse(row.config) as Record<string, unknown>,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export interface ProjectsRepository {
  create(input: CreateProjectInput): ProjectRecord;
  get(id: string): ProjectRecord | undefined;
  list(): ProjectRecord[];
  update(id: string, patch: UpdateProjectInput): ProjectRecord | undefined;
  remove(id: string): boolean;
}

export function createProjectsRepository(db: DatabaseSync): ProjectsRepository {
  function get(id: string): ProjectRecord | undefined {
    const row = db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as ProjectRow | undefined;
    return row === undefined ? undefined : toRecord(row);
  }

  return {
    get,
    create(input) {
      if (!input.name || input.name.trim().length === 0) {
        throw new Error("Project name must not be empty");
      }
      const id = newId("prj");
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO projects (id, name, description, config, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.name.trim(),
        input.description ?? null,
        JSON.stringify(input.config ?? {}),
        timestamp,
        timestamp,
      );
      return get(id)!;
    },
    list() {
      const rows = db.prepare("SELECT * FROM projects ORDER BY created_at").all() as unknown as ProjectRow[];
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
      if (patch.description !== undefined) {
        sets.push("description = ?");
        values.push(patch.description);
      }
      if (patch.config !== undefined) {
        sets.push("config = ?");
        values.push(JSON.stringify(patch.config));
      }
      if (sets.length === 0) return existing;

      sets.push("updated_at = ?");
      values.push(nowIso());
      values.push(id);
      db.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`).run(...values);
      return get(id);
    },
    remove(id) {
      const result = db.prepare("DELETE FROM projects WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
  };
}