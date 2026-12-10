import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@sentinelqa/core";
import { orderedMigrations } from "./migrations/index.js";

/**
 * Migration runner: applies pending numbered migrations in order, each inside
 * a transaction, recording them in `schema_migrations`. Idempotent.
 */

export interface MigrationResult {
  applied: string[];
}

export function migrate(db: DatabaseSync): MigrationResult {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const rows = db.prepare("SELECT id FROM schema_migrations").all() as { id: string }[];
  const alreadyApplied = new Set(rows.map((row) => row.id));
  const applied: string[] = [];

  for (const migration of orderedMigrations()) {
    if (alreadyApplied.has(migration.id)) continue;

    db.exec("BEGIN");
    try {
      db.exec(migration.sql);
      db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
        migration.id,
        nowIso(),
      );
      db.exec("COMMIT");
      applied.push(migration.id);
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  return { applied };
}

export function appliedMigrations(db: DatabaseSync): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id         TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);
  const rows = db.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as { id: string }[];
  return rows.map((row) => row.id);
}