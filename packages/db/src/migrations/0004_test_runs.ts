import type { SqlMigration } from "./index.js";

/** Test execution records: runs, results and artifacts (instructions §16 Test Runs). */
export const migration0004TestRuns: SqlMigration = {
  id: "0004_test_runs",
  sql: `
    CREATE TABLE IF NOT EXISTS test_runs (
      id              TEXT PRIMARY KEY,
      project_id      TEXT REFERENCES projects(id) ON DELETE CASCADE,
      status          TEXT NOT NULL,
      project_dir     TEXT,
      suite_filter    TEXT,
      stats           TEXT,
      correlation_id  TEXT,
      started_at      TEXT NOT NULL,
      finished_at     TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_test_runs_project ON test_runs (project_id);
    CREATE INDEX IF NOT EXISTS idx_test_runs_status  ON test_runs (status);

    CREATE TABLE IF NOT EXISTS test_results (
      id            TEXT PRIMARY KEY,
      run_id        TEXT NOT NULL REFERENCES test_runs(id) ON DELETE CASCADE,
      test_id       TEXT,
      spec_file     TEXT,
      title         TEXT NOT NULL,
      project_name  TEXT,
      status        TEXT NOT NULL,
      duration_ms   INTEGER,
      attempts      INTEGER NOT NULL DEFAULT 1,
      error         TEXT,
      artifacts     TEXT,
      at            TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_test_results_run  ON test_results (run_id);
    CREATE INDEX IF NOT EXISTS idx_test_results_test ON test_results (test_id);
  `,
};