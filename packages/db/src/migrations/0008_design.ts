import type { SqlMigration } from "./index.js";

/**
 * AI Test Designer persistence (instructions §8, Phase 5): ingested
 * requirements and generated test cases with their approval lifecycle.
 * Case content changes reset approval to pending (observed/generated ≠ approved).
 */
export const migration0008Design: SqlMigration = {
  id: "0008_design",
  sql: `
    CREATE TABLE IF NOT EXISTS requirements (
      project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      id           TEXT NOT NULL,
      title        TEXT NOT NULL,
      description  TEXT NOT NULL,
      source       TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'pending',
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_requirements_project ON requirements (project_id);

    CREATE TABLE IF NOT EXISTS test_cases (
      project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      id           TEXT NOT NULL,
      title        TEXT NOT NULL,
      case_json    TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'pending',
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_test_cases_project ON test_cases (project_id);
    CREATE INDEX IF NOT EXISTS idx_test_cases_status  ON test_cases (project_id, status);
  `,
};
