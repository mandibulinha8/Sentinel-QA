import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import {
  ValidationError,
  newId,
  nowIso,
  isTerminalJobStatus,
  jobKindSchema,
  jobStatusSchema,
  type JobKind,
  type JobStatus,
} from "@sentinelqa/core";

/**
 * Persistent job records (ADR-0008). The state machine itself lives in the
 * runtime package; this repository only persists state and events.
 */

export interface JobRecord {
  id: string;
  kind: JobKind;
  status: JobStatus;
  projectId: string | null;
  correlationId: string | null;
  params: unknown;
  progress: unknown;
  budget: unknown;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CreateJobInput {
  kind: JobKind;
  projectId?: string | null;
  correlationId?: string | null;
  params?: unknown;
  budget?: unknown;
}

export interface UpdateJobInput {
  status?: JobStatus;
  error?: string | null;
  progress?: unknown;
  params?: unknown;
  budget?: unknown;
}

export interface JobEventRecord {
  id: string;
  jobId: string;
  seq: number;
  type: string;
  payload: unknown;
  at: string;
}

export interface ListJobsFilter {
  status?: JobStatus;
  kind?: JobKind;
  projectId?: string;
  limit?: number;
  offset?: number;
}

interface JobRow {
  id: string;
  kind: string;
  status: string;
  project_id: string | null;
  correlation_id: string | null;
  params: string | null;
  progress: string | null;
  budget: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function parseJson(value: string | null): unknown {
  return value === null ? null : (JSON.parse(value) as unknown);
}

function toRecord(row: JobRow): JobRecord {
  return {
    id: row.id,
    kind: row.kind as JobKind,
    status: row.status as JobStatus,
    projectId: row.project_id,
    correlationId: row.correlation_id,
    params: parseJson(row.params),
    progress: parseJson(row.progress),
    budget: parseJson(row.budget),
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export interface JobsRepository {
  create(input: CreateJobInput): JobRecord;
  get(id: string): JobRecord | undefined;
  list(filter?: ListJobsFilter): JobRecord[];
  update(id: string, patch: UpdateJobInput): JobRecord | undefined;
  appendEvent(jobId: string, type: string, payload?: unknown): JobEventRecord;
  listEvents(jobId: string, limit?: number): JobEventRecord[];
}

export function createJobsRepository(db: DatabaseSync): JobsRepository {
  function get(id: string): JobRecord | undefined {
    const row = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id) as JobRow | undefined;
    return row === undefined ? undefined : toRecord(row);
  }

  return {
    get,
    create(input) {
      const kind = jobKindSchema.safeParse(input.kind);
      if (!kind.success) {
        throw new ValidationError(`Invalid job kind: ${String(input.kind)}`, {
          details: kind.error.issues,
        });
      }
      const id = newId("job");
      const timestamp = nowIso();
      db.prepare(
        `INSERT INTO jobs (id, kind, status, project_id, correlation_id, params, progress, budget, error,
                           created_at, updated_at, started_at, finished_at)
         VALUES (?, ?, 'queued', ?, ?, ?, NULL, ?, NULL, ?, ?, NULL, NULL)`,
      ).run(
        id,
        kind.data,
        input.projectId ?? null,
        input.correlationId ?? null,
        input.params === undefined ? null : JSON.stringify(input.params),
        input.budget === undefined ? null : JSON.stringify(input.budget),
        timestamp,
        timestamp,
      );
      return get(id)!;
    },
    list(filter = {}) {
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (filter.status !== undefined) {
        const parsed = jobStatusSchema.safeParse(filter.status);
        if (!parsed.success) throw new ValidationError(`Invalid job status filter: ${filter.status}`);
        where.push("status = ?");
        values.push(parsed.data);
      }
      if (filter.kind !== undefined) {
        where.push("kind = ?");
        values.push(filter.kind);
      }
      if (filter.projectId !== undefined) {
        where.push("project_id = ?");
        values.push(filter.projectId);
      }
      const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 50)), 500);
      const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
      const sql = `SELECT * FROM jobs ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
                   ORDER BY rowid DESC LIMIT ? OFFSET ?`;
      const rows = db.prepare(sql).all(...values, limit, offset) as unknown as JobRow[];
      return rows.map(toRecord);
    },
    update(id, patch) {
      const existing = get(id);
      if (existing === undefined) return undefined;

      let status = existing.status;
      if (patch.status !== undefined) {
        const parsed = jobStatusSchema.safeParse(patch.status);
        if (!parsed.success) {
          throw new ValidationError(`Invalid job status: ${String(patch.status)}`);
        }
        status = parsed.data;
      }

      const timestamp = nowIso();
      const startedAt =
        existing.startedAt ?? (status === "running" ? timestamp : null);
      const finishedAt = isTerminalJobStatus(status) ? (existing.finishedAt ?? timestamp) : existing.finishedAt;

      const sets = ["status = ?", "updated_at = ?", "started_at = ?", "finished_at = ?"];
      const values: SQLInputValue[] = [status, timestamp, startedAt, finishedAt];

      if (patch.error !== undefined) {
        sets.push("error = ?");
        values.push(patch.error);
      }
      if (patch.progress !== undefined) {
        sets.push("progress = ?");
        values.push(JSON.stringify(patch.progress));
      }
      if (patch.params !== undefined) {
        sets.push("params = ?");
        values.push(JSON.stringify(patch.params));
      }
      if (patch.budget !== undefined) {
        sets.push("budget = ?");
        values.push(JSON.stringify(patch.budget));
      }

      values.push(id);
      db.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`).run(...values);
      return get(id);
    },
    appendEvent(jobId, type, payload) {
      const jobExists = db.prepare("SELECT id FROM jobs WHERE id = ?").get(jobId);
      if (jobExists === undefined) {
        throw new ValidationError(`Cannot append event: job ${jobId} does not exist`);
      }
      const row = db
        .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM job_events WHERE job_id = ?")
        .get(jobId) as { seq: number };
      const seq = Number(row.seq) + 1;
      const id = newId("evt");
      const at = nowIso();
      db.prepare(
        `INSERT INTO job_events (id, job_id, seq, type, payload, at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, jobId, seq, type, payload === undefined ? null : JSON.stringify(payload), at);
      return { id, jobId, seq, type, payload: payload ?? null, at };
    },
    listEvents(jobId, limit = 200) {
      const rows = db
        .prepare("SELECT * FROM job_events WHERE job_id = ? ORDER BY seq LIMIT ?")
        .all(jobId, Math.min(Math.max(1, Math.trunc(limit)), 1000)) as unknown as {
        id: string;
        job_id: string;
        seq: number;
        type: string;
        payload: string | null;
        at: string;
      }[];
      return rows.map((row) => ({
        id: row.id,
        jobId: row.job_id,
        seq: Number(row.seq),
        type: row.type,
        payload: parseJson(row.payload),
        at: row.at,
      }));
    },
  };
}