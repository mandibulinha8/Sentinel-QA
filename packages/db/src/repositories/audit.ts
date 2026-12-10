import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { newId, nowIso } from "@sentinelqa/core";

/** Append-only audit trail (ADR-0009). */

export interface AuditInput {
  actor?: string | null;
  action: string;
  entityType?: string | null;
  entityId?: string | null;
  correlationId?: string | null;
  payload?: unknown;
}

export interface AuditRecord {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  correlationId: string | null;
  payload: unknown;
}

export interface ListAuditFilter {
  entityType?: string;
  entityId?: string;
  correlationId?: string;
  limit?: number;
  offset?: number;
}

interface AuditRow {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  correlation_id: string | null;
  payload: string | null;
}

function toRecord(row: AuditRow): AuditRecord {
  return {
    id: row.id,
    at: row.at,
    actor: row.actor,
    action: row.action,
    entityType: row.entity_type,
    entityId: row.entity_id,
    correlationId: row.correlation_id,
    payload: row.payload === null ? null : (JSON.parse(row.payload) as unknown),
  };
}

export interface AuditRepository {
  append(input: AuditInput): AuditRecord;
  list(filter?: ListAuditFilter): AuditRecord[];
}

export function createAuditRepository(db: DatabaseSync): AuditRepository {
  return {
    append(input) {
      const id = newId("evt");
      const at = nowIso();
      db.prepare(
        `INSERT INTO audit_log (id, at, actor, action, entity_type, entity_id, correlation_id, payload)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        at,
        input.actor ?? null,
        input.action,
        input.entityType ?? null,
        input.entityId ?? null,
        input.correlationId ?? null,
        input.payload === undefined ? null : JSON.stringify(input.payload),
      );
      return {
        id,
        at,
        actor: input.actor ?? null,
        action: input.action,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        correlationId: input.correlationId ?? null,
        payload: input.payload ?? null,
      };
    },
    list(filter = {}) {
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (filter.entityType !== undefined) {
        where.push("entity_type = ?");
        values.push(filter.entityType);
      }
      if (filter.entityId !== undefined) {
        where.push("entity_id = ?");
        values.push(filter.entityId);
      }
      if (filter.correlationId !== undefined) {
        where.push("correlation_id = ?");
        values.push(filter.correlationId);
      }
      const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 50)), 500);
      const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
      const sql = `SELECT * FROM audit_log ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
                   ORDER BY rowid DESC LIMIT ? OFFSET ?`;
      const rows = db.prepare(sql).all(...values, limit, offset) as unknown as AuditRow[];
      return rows.map(toRecord);
    },
  };
}