import type { SqlMigration } from "./index.js";

/**
 * Foundation tables: settings, projects, environments, credentials.
 *
 * Conventions: TEXT primary keys with entity prefixes (see core/ids),
 * JSON payloads in TEXT columns, UTC ISO-8601 timestamps.
 */
export const migration0001Foundation: SqlMigration = {
  id: "0001_foundation",
  sql: `
    CREATE TABLE IF NOT EXISTS settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id          TEXT PRIMARY KEY,
      name        TEXT NOT NULL,
      description TEXT,
      config      TEXT NOT NULL DEFAULT '{}',
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS environments (
      id         TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name       TEXT NOT NULL,
      base_url   TEXT NOT NULL,
      auth       TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, name)
    );

    CREATE INDEX IF NOT EXISTS idx_environments_project
      ON environments (project_id);

    CREATE TABLE IF NOT EXISTS credentials (
      id               TEXT PRIMARY KEY,
      project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      environment_id   TEXT REFERENCES environments(id) ON DELETE SET NULL,
      name             TEXT NOT NULL,
      username         TEXT,
      secret_encrypted TEXT NOT NULL,
      role             TEXT,
      created_at       TEXT NOT NULL,
      updated_at       TEXT NOT NULL,
      UNIQUE (project_id, name)
    );

    CREATE INDEX IF NOT EXISTS idx_credentials_project
      ON credentials (project_id);
  `,
};