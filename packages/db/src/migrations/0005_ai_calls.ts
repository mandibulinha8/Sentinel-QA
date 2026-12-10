import type { SqlMigration } from "./index.js";

/** AI call metrics and traceability (ADR-0004 / ADR-0009, instructions §2 / §17). */
export const migration0005AiCalls: SqlMigration = {
  id: "0005_ai_calls",
  sql: `
    CREATE TABLE IF NOT EXISTS ai_calls (
      id                 TEXT PRIMARY KEY,
      correlation_id     TEXT,
      job_id             TEXT,
      task               TEXT NOT NULL,
      role               TEXT,
      provider_id        TEXT NOT NULL,
      model_id           TEXT NOT NULL,
      mode               TEXT NOT NULL,
      status             TEXT NOT NULL,
      attempts           INTEGER NOT NULL DEFAULT 1,
      prompt_tokens      INTEGER,
      completion_tokens  INTEGER,
      latency_ms         INTEGER,
      started_at         TEXT NOT NULL,
      finished_at        TEXT,
      error              TEXT,
      metadata           TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_ai_calls_correlation ON ai_calls (correlation_id);
    CREATE INDEX IF NOT EXISTS idx_ai_calls_job         ON ai_calls (job_id);
    CREATE INDEX IF NOT EXISTS idx_ai_calls_task        ON ai_calls (task);
    CREATE INDEX IF NOT EXISTS idx_ai_calls_started     ON ai_calls (started_at);
  `,
};