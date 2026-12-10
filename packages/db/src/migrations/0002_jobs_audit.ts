import type { SqlMigration } from "./index.js";

/** Job orchestration (ADR-0008) and audit trail (ADR-0009). */
export const migration0002JobsAudit: SqlMigration = {
  id: "0002_jobs_audit",
  sql: `
    CREATE TABLE IF NOT EXISTS jobs (
      id             TEXT PRIMARY KEY,
      kind           TEXT NOT NULL,
      status         TEXT NOT NULL,
      project_id     TEXT,
      correlation_id TEXT,
      params         TEXT,
      progress       TEXT,
      budget         TEXT,
      error          TEXT,
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL,
      started_at     TEXT,
      finished_at    TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_jobs_status  ON jobs (status);
    CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs (project_id);

    CREATE TABLE IF NOT EXISTS job_events (
      id      TEXT PRIMARY KEY,
      job_id  TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      seq     INTEGER NOT NULL,
      type    TEXT NOT NULL,
      payload TEXT,
      at      TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events (job_id, seq);

    CREATE TABLE IF NOT EXISTS audit_log (
      id             TEXT PRIMARY KEY,
      at             TEXT NOT NULL,
      actor          TEXT,
      action         TEXT NOT NULL,
      entity_type    TEXT,
      entity_id      TEXT,
      correlation_id TEXT,
      payload        TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log (entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_audit_at     ON audit_log (at);
  `,
};