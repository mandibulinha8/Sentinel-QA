import { DatabaseSync } from "node:sqlite";

/**
 * Database connection helper (ADR-0002).
 *
 * Uses the built-in `node:sqlite` (Node >= 22.5): zero native dependencies.
 * One connection per process; all access goes through typed repositories.
 */

export const MEMORY_DATABASE = ":memory:";

export interface OpenDatabaseOptions {
  /** Enforce foreign keys (default: true). */
  foreignKeys?: boolean;
  /** Use WAL journal mode for file databases (default: true; no-op in memory). */
  wal?: boolean;
  /** busy_timeout in milliseconds (default: 5000). */
  busyTimeoutMs?: number;
}

export function openDatabase(path: string = MEMORY_DATABASE, options: OpenDatabaseOptions = {}): DatabaseSync {
  const { foreignKeys = true, wal = true, busyTimeoutMs = 5000 } = options;

  const db = new DatabaseSync(path);

  if (path !== MEMORY_DATABASE && wal) {
    db.exec("PRAGMA journal_mode = WAL");
  }
  if (foreignKeys) {
    db.exec("PRAGMA foreign_keys = ON");
  }
  if (busyTimeoutMs > 0) {
    db.exec(`PRAGMA busy_timeout = ${Math.trunc(busyTimeoutMs)}`);
  }

  return db;
}

export function closeDatabase(db: DatabaseSync): void {
  db.close();
}