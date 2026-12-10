import type { SqlMigration } from "./index.js";

/**
 * Intelligent Maintenance persistence (instructions §15, Phase 9): repair
 * proposals with their review lifecycle (proposed → approved/rejected →
 * applied → reverted). The full proposal document (diagnosis evidence,
 * original vs candidate state, changes, validation) is stored verbatim as
 * JSON; key fields are indexed for listing/filtering.
 */
export const migration0009Maintenance: SqlMigration = {
  id: "0009_maintenance",
  sql: `
    CREATE TABLE IF NOT EXISTS repair_proposals (
      id            TEXT PRIMARY KEY,
      project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      test_id       TEXT NOT NULL,
      category      TEXT NOT NULL,
      kind          TEXT NOT NULL,
      element_logical_id TEXT,
      confidence    REAL NOT NULL,
      status        TEXT NOT NULL DEFAULT 'proposed',
      diagnosis_json TEXT NOT NULL,
      original_json TEXT NOT NULL,
      candidate_json TEXT NOT NULL,
      changes_json  TEXT NOT NULL,
      affected_tests_json TEXT NOT NULL,
      validation_json TEXT,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_repair_proposals_project ON repair_proposals (project_id);
    CREATE INDEX IF NOT EXISTS idx_repair_proposals_status  ON repair_proposals (project_id, status);
    CREATE INDEX IF NOT EXISTS idx_repair_proposals_test    ON repair_proposals (project_id, test_id);
  `,
};
