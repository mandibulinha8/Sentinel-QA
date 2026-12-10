import type { SqlMigration } from "./index.js";

/**
 * Intelligent Element Registry (ADR-0006): semantic elements with locator
 * candidates and change history.
 */
export const migration0003Elements: SqlMigration = {
  id: "0003_elements",
  sql: `
    CREATE TABLE IF NOT EXISTS elements (
      id                 TEXT PRIMARY KEY,
      project_id         TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      logical_id         TEXT NOT NULL,
      page_node_id       TEXT,
      description        TEXT,
      role               TEXT,
      accessible_name    TEXT,
      structural_context TEXT,
      attributes         TEXT NOT NULL DEFAULT '{}',
      candidates         TEXT NOT NULL DEFAULT '[]',
      status             TEXT NOT NULL DEFAULT 'active',
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL,
      UNIQUE (project_id, logical_id)
    );

    CREATE INDEX IF NOT EXISTS idx_elements_project ON elements (project_id);
    CREATE INDEX IF NOT EXISTS idx_elements_logical ON elements (project_id, logical_id);

    CREATE TABLE IF NOT EXISTS element_history (
      id         TEXT PRIMARY KEY,
      element_id TEXT NOT NULL REFERENCES elements(id) ON DELETE CASCADE,
      change     TEXT NOT NULL,
      at         TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_element_history ON element_history (element_id);
  `,
};