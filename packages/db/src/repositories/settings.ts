import type { DatabaseSync } from "node:sqlite";
import { nowIso } from "@sentinelqa/core";

/** Key-value settings with JSON values. */

export interface SettingsRepository {
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  remove(key: string): boolean;
  all(): Record<string, unknown>;
}

export function createSettingsRepository(db: DatabaseSync): SettingsRepository {
  return {
    get<T = unknown>(key: string): T | undefined {
      const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
        | { value: string }
        | undefined;
      return row === undefined ? undefined : (JSON.parse(row.value) as T);
    },
    set(key, value) {
      db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ).run(key, JSON.stringify(value ?? null), nowIso());
    },
    remove(key) {
      const result = db.prepare("DELETE FROM settings WHERE key = ?").run(key);
      return Number(result.changes) > 0;
    },
    all() {
      const rows = db.prepare("SELECT key, value FROM settings ORDER BY key").all() as {
        key: string;
        value: string;
      }[];
      const result: Record<string, unknown> = {};
      for (const row of rows) {
        result[row.key] = JSON.parse(row.value) as unknown;
      }
      return result;
    },
  };
}