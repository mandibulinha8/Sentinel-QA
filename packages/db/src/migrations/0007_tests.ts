import type { SqlMigration } from "./index.js";

/**
 * Test IR persistence (ADR-0003, instructions §12/§13): recorded/generated
 * Test IR documents are the source of truth the compiler consumes. `status`
 * tracks the review lifecycle (draft → approved → archived); assertions
 * carry their own provenance inside the IR.
 */
export const migration0007Tests: SqlMigration = {
  id: "0007_tests",
  sql: `
    CREATE TABLE IF NOT EXISTS tests (
      project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      id           TEXT NOT NULL,
      suite        TEXT NOT NULL,
      name         TEXT NOT NULL,
      ir           TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'draft',
      recording_id TEXT,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_tests_project ON tests (project_id);
    CREATE INDEX IF NOT EXISTS idx_tests_status  ON tests (project_id, status);

    CREATE TABLE IF NOT EXISTS flows (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      id         TEXT NOT NULL,
      name       TEXT NOT NULL,
      ir         TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    );

    CREATE INDEX IF NOT EXISTS idx_flows_project ON flows (project_id);
  `,
};
