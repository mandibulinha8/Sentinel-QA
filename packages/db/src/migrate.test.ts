import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appliedMigrations, closeDatabase, migrate, openDatabase } from "./index.js";

let tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
  tempDirs = [];
});

function tableNames(db: ReturnType<typeof openDatabase>): string[] {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all() as { name: string }[];
  return rows.map((row) => row.name);
}

describe("migrate", () => {
  it("applies all pending migrations in order (idempotent)", () => {
    const db = openDatabase(":memory:");
    try {
      const first = migrate(db);
      expect(first.applied).toEqual([
        "0001_foundation",
        "0002_jobs_audit",
        "0003_elements",
        "0004_test_runs",
        "0005_ai_calls",
        "0006_knowledge",
        "0007_tests",
        "0008_design",
        "0009_maintenance",
      ]);

      const second = migrate(db);
      expect(second.applied).toEqual([]);

      const tables = tableNames(db);
      for (const table of [
        "schema_migrations",
        "settings",
        "projects",
        "environments",
        "credentials",
        "elements",
        "element_history",
        "jobs",
        "job_events",
        "audit_log",
        "test_runs",
        "test_results",
        "ai_calls",
        "kb_nodes",
        "kb_edges",
        "tests",
        "flows",
        "requirements",
        "test_cases",
        "repair_proposals",
      ]) {
        expect(tables, table).toContain(table);
      }
      expect(appliedMigrations(db)).toEqual([
        "0001_foundation",
        "0002_jobs_audit",
        "0003_elements",
        "0004_test_runs",
        "0005_ai_calls",
        "0006_knowledge",
        "0007_tests",
        "0008_design",
        "0009_maintenance",
      ]);
    } finally {
      closeDatabase(db);
    }
  });

  it("persists schema across reopens of a file database", () => {
    const dir = mkdtempSync(join(tmpdir(), "sentinelqa-db-"));
    tempDirs.push(dir);
    const file = join(dir, "test.sqlite");

    const db1 = openDatabase(file);
    migrate(db1);
    closeDatabase(db1);

    const db2 = openDatabase(file);
    try {
      expect(migrate(db2).applied).toEqual([]);
      expect(tableNames(db2)).toContain("projects");
    } finally {
      closeDatabase(db2);
    }
  });

  it("enables foreign keys by default", () => {
    const db = openDatabase(":memory:");
    try {
      const row = db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number };
      expect(Number(row.foreign_keys)).toBe(1);
    } finally {
      closeDatabase(db);
    }
  });
});