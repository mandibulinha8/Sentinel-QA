import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ValidationError, newId, nowIso } from "@sentinelqa/core";

/** Test execution persistence: runs, per-spec results (instructions §16 Test Runs). */

export const RUN_STATUSES = ["running", "finished", "failed", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const TEST_RESULT_STATUSES = ["passed", "failed", "flaky", "skipped"] as const;
export type TestResultStatus = (typeof TEST_RESULT_STATUSES)[number];

const RUN_STATUS_SET = new Set<string>(RUN_STATUSES);
const RESULT_STATUS_SET = new Set<string>(TEST_RESULT_STATUSES);

export interface TestRunRecord {
  id: string;
  projectId: string | null;
  status: RunStatus;
  projectDir: string | null;
  suiteFilter: string | null;
  stats: unknown;
  correlationId: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface TestResultRecord {
  id: string;
  runId: string;
  testId: string | null;
  specFile: string | null;
  title: string;
  projectName: string | null;
  status: TestResultStatus;
  durationMs: number | null;
  attempts: number;
  error: string | null;
  artifacts: unknown;
  at: string;
}

export interface StartRunInput {
  projectId?: string | null;
  projectDir?: string | null;
  suiteFilter?: string | null;
  correlationId?: string | null;
}

export interface FinishRunInput {
  status: Exclude<RunStatus, "running">;
  stats?: unknown;
}

export interface AddResultInput {
  runId: string;
  testId?: string | null;
  specFile?: string | null;
  title: string;
  projectName?: string | null;
  status: TestResultStatus;
  durationMs?: number | null;
  attempts?: number;
  error?: string | null;
  artifacts?: unknown;
}

export interface ListRunsFilter {
  projectId?: string;
  status?: RunStatus;
  limit?: number;
  offset?: number;
}

interface RunRow {
  id: string;
  project_id: string | null;
  status: string;
  project_dir: string | null;
  suite_filter: string | null;
  stats: string | null;
  correlation_id: string | null;
  started_at: string;
  finished_at: string | null;
}

interface ResultRow {
  id: string;
  run_id: string;
  test_id: string | null;
  spec_file: string | null;
  title: string;
  project_name: string | null;
  status: string;
  duration_ms: number | null;
  attempts: number;
  error: string | null;
  artifacts: string | null;
  at: string;
}

function toRun(row: RunRow): TestRunRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    status: row.status as RunStatus,
    projectDir: row.project_dir,
    suiteFilter: row.suite_filter,
    stats: row.stats === null ? null : (JSON.parse(row.stats) as unknown),
    correlationId: row.correlation_id,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

function toResult(row: ResultRow): TestResultRecord {
  return {
    id: row.id,
    runId: row.run_id,
    testId: row.test_id,
    specFile: row.spec_file,
    title: row.title,
    projectName: row.project_name,
    status: row.status as TestResultStatus,
    durationMs: row.duration_ms === null ? null : Number(row.duration_ms),
    attempts: Number(row.attempts),
    error: row.error,
    artifacts: row.artifacts === null ? null : (JSON.parse(row.artifacts) as unknown),
    at: row.at,
  };
}

export interface TestRunsRepository {
  startRun(input?: StartRunInput): TestRunRecord;
  finishRun(id: string, input: FinishRunInput): TestRunRecord | undefined;
  getRun(id: string): TestRunRecord | undefined;
  listRuns(filter?: ListRunsFilter): TestRunRecord[];
  addResult(input: AddResultInput): TestResultRecord;
  listResults(runId: string): TestResultRecord[];
}

export function createTestRunsRepository(db: DatabaseSync): TestRunsRepository {
  function checkRunStatus(value: string): RunStatus {
    if (!RUN_STATUS_SET.has(value)) throw new ValidationError(`Invalid run status: ${value}`);
    return value as RunStatus;
  }

  return {
    startRun(input = {}) {
      const id = newId("run");
      const startedAt = nowIso();
      db.prepare(
        `INSERT INTO test_runs (id, project_id, status, project_dir, suite_filter, stats, correlation_id, started_at, finished_at)
         VALUES (?, ?, 'running', ?, ?, NULL, ?, ?, NULL)`,
      ).run(
        id,
        input.projectId ?? null,
        input.projectDir ?? null,
        input.suiteFilter ?? null,
        input.correlationId ?? null,
        startedAt,
      );
      return {
        id,
        projectId: input.projectId ?? null,
        status: "running",
        projectDir: input.projectDir ?? null,
        suiteFilter: input.suiteFilter ?? null,
        stats: null,
        correlationId: input.correlationId ?? null,
        startedAt,
        finishedAt: null,
      };
    },
    finishRun(id, input) {
      const existing = db.prepare("SELECT * FROM test_runs WHERE id = ?").get(id) as unknown as RunRow | undefined;
      if (existing === undefined) return undefined;
      db.prepare("UPDATE test_runs SET status = ?, stats = ?, finished_at = ? WHERE id = ?").run(
        input.status,
        input.stats === undefined ? existing.stats : JSON.stringify(input.stats),
        nowIso(),
        id,
      );
      const row = db.prepare("SELECT * FROM test_runs WHERE id = ?").get(id) as unknown as RunRow;
      return toRun(row);
    },
    getRun(id) {
      const row = db.prepare("SELECT * FROM test_runs WHERE id = ?").get(id) as unknown as RunRow | undefined;
      return row === undefined ? undefined : toRun(row);
    },
    listRuns(filter = {}) {
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (filter.projectId !== undefined) {
        where.push("project_id = ?");
        values.push(filter.projectId);
      }
      if (filter.status !== undefined) {
        where.push("status = ?");
        values.push(checkRunStatus(filter.status));
      }
      const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 50)), 500);
      const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
      const rows = db
        .prepare(
          `SELECT * FROM test_runs ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY rowid DESC LIMIT ? OFFSET ?`,
        )
        .all(...values, limit, offset) as unknown as RunRow[];
      return rows.map(toRun);
    },
    addResult(input) {
      const run = db.prepare("SELECT id FROM test_runs WHERE id = ?").get(input.runId) as { id: string } | undefined;
      if (run === undefined) {
        throw new ValidationError(`Cannot add result: run ${input.runId} does not exist`);
      }
      if (!RESULT_STATUS_SET.has(input.status)) {
        throw new ValidationError(`Invalid result status: ${input.status}`);
      }
      const id = newId("run");
      const at = nowIso();
      db.prepare(
        `INSERT INTO test_results
           (id, run_id, test_id, spec_file, title, project_name, status, duration_ms, attempts, error, artifacts, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.runId,
        input.testId ?? null,
        input.specFile ?? null,
        input.title,
        input.projectName ?? null,
        input.status,
        input.durationMs ?? null,
        input.attempts ?? 1,
        input.error ?? null,
        input.artifacts === undefined ? null : JSON.stringify(input.artifacts),
        at,
      );
      return {
        id,
        runId: input.runId,
        testId: input.testId ?? null,
        specFile: input.specFile ?? null,
        title: input.title,
        projectName: input.projectName ?? null,
        status: input.status,
        durationMs: input.durationMs ?? null,
        attempts: input.attempts ?? 1,
        error: input.error ?? null,
        artifacts: input.artifacts ?? null,
        at,
      };
    },
    listResults(runId) {
      const rows = db
        .prepare("SELECT * FROM test_results WHERE run_id = ? ORDER BY rowid")
        .all(runId) as unknown as ResultRow[];
      return rows.map(toResult);
    },
  };
}