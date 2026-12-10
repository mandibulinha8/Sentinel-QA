import type { SqlMigration } from "./index.js";

/** Application Knowledge Base (ADR-0005, instructions §4): relational graph. */
export const migration0006Knowledge: SqlMigration = {
  id: "0006_knowledge",
  sql: `
    CREATE TABLE IF NOT EXISTS kb_nodes (
      id           TEXT PRIMARY KEY,
      kind         TEXT NOT NULL,
      project_id   TEXT REFERENCES projects(id) ON DELETE CASCADE,
      parent_id    TEXT REFERENCES kb_nodes(id) ON DELETE SET NULL,
      name         TEXT,
      url_pattern  TEXT,
      fingerprint  TEXT,
      metadata     TEXT,
      provenance   TEXT NOT NULL,
      verified_at  TEXT,
      stale        INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_nodes_dedup
      ON kb_nodes (project_id, kind, fingerprint)
      WHERE fingerprint IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_kb_nodes_project_kind ON kb_nodes (project_id, kind);
    CREATE INDEX IF NOT EXISTS idx_kb_nodes_parent       ON kb_nodes (parent_id);
    CREATE INDEX IF NOT EXISTS idx_kb_nodes_url          ON kb_nodes (project_id, url_pattern);
    CREATE INDEX IF NOT EXISTS idx_kb_nodes_stale        ON kb_nodes (project_id, stale);

    CREATE TABLE IF NOT EXISTS kb_edges (
      id          TEXT PRIMARY KEY,
      project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      from_id     TEXT NOT NULL REFERENCES kb_nodes(id) ON DELETE CASCADE,
      to_id       TEXT NOT NULL REFERENCES kb_nodes(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL,
      metadata    TEXT,
      provenance  TEXT NOT NULL,
      created_at  TEXT NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS uq_kb_edges_dedup
      ON kb_edges (project_id, from_id, to_id, kind);
    CREATE INDEX IF NOT EXISTS idx_kb_edges_project_from ON kb_edges (project_id, from_id);
    CREATE INDEX IF NOT EXISTS idx_kb_edges_project_to   ON kb_edges (project_id, to_id);
    CREATE INDEX IF NOT EXISTS idx_kb_edges_kind         ON kb_edges (project_id, kind);
  `,
};