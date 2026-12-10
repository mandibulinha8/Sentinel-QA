import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ValidationError, newId } from "@sentinelqa/core";

/**
 * AI call metrics persistence (ADR-0004 / ADR-0009). Every chat call made by
 * the platform records one row here: correlation, task, provider/model/role,
 * tokens, latency, status and sanitized error. Feeds the AI Activity UI and
 * the JSONL trace exports.
 */

export const AI_CALL_STATUSES = ["ok", "error", "cancelled", "rejected"] as const;
export type AiCallStatus = (typeof AI_CALL_STATUSES)[number];

export const AI_CALL_MODES = ["text", "structured", "tools"] as const;
export type AiCallMode = (typeof AI_CALL_MODES)[number];

const STATUS_SET = new Set<string>(AI_CALL_STATUSES);

export interface AiCallRecord {
  id: string;
  correlationId: string | null;
  jobId: string | null;
  task: string;
  role: string | null;
  providerId: string;
  modelId: string;
  mode: AiCallMode;
  status: AiCallStatus;
  attempts: number;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number | null;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  metadata: unknown;
}

export interface NewAiCallRecord {
  correlationId?: string | null;
  jobId?: string | null;
  task: string;
  role?: string | null;
  providerId: string;
  modelId: string;
  mode: AiCallMode;
  status: AiCallStatus;
  attempts?: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  latencyMs?: number | null;
  startedAt: string;
  finishedAt?: string | null;
  error?: string | null;
  metadata?: unknown;
}

export interface ListAiCallsFilter {
  correlationId?: string;
  jobId?: string;
  task?: string;
  status?: AiCallStatus;
  providerId?: string;
  modelId?: string;
  limit?: number;
  offset?: number;
}

export interface AiActivitySummary {
  totalCalls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  rejectedCalls: number;
  promptTokens: number;
  completionTokens: number;
  averageLatencyMs: number | null;
  byTask: Array<{ task: string; calls: number }>;
  byModel: Array<{ providerId: string; modelId: string; calls: number }>;
}

interface AiCallRow {
  id: string;
  correlation_id: string | null;
  job_id: string | null;
  task: string;
  role: string | null;
  provider_id: string;
  model_id: string;
  mode: string;
  status: string;
  attempts: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  latency_ms: number | null;
  started_at: string;
  finished_at: string | null;
  error: string | null;
  metadata: string | null;
}

function toRecord(row: AiCallRow): AiCallRecord {
  return {
    id: row.id,
    correlationId: row.correlation_id,
    jobId: row.job_id,
    task: row.task,
    role: row.role,
    providerId: row.provider_id,
    modelId: row.model_id,
    mode: row.mode as AiCallMode,
    status: row.status as AiCallStatus,
    attempts: Number(row.attempts),
    promptTokens: row.prompt_tokens === null ? null : Number(row.prompt_tokens),
    completionTokens: row.completion_tokens === null ? null : Number(row.completion_tokens),
    latencyMs: row.latency_ms === null ? null : Number(row.latency_ms),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    error: row.error,
    metadata: row.metadata === null ? null : (JSON.parse(row.metadata) as unknown),
  };
}

export interface AiCallsRepository {
  record(input: NewAiCallRecord): AiCallRecord;
  get(id: string): AiCallRecord | undefined;
  list(filter?: ListAiCallsFilter): AiCallRecord[];
  summarize(filter?: Omit<ListAiCallsFilter, "limit" | "offset">): AiActivitySummary;
}

export function createAiCallsRepository(db: DatabaseSync): AiCallsRepository {
  function checkStatus(value: string): AiCallStatus {
    if (!STATUS_SET.has(value)) throw new ValidationError(`Invalid ai call status: ${value}`);
    return value as AiCallStatus;
  }

  function listCalls(filter: ListAiCallsFilter = {}): AiCallRecord[] {
    const where: string[] = [];
    const values: SQLInputValue[] = [];
    if (filter.correlationId !== undefined) {
      where.push("correlation_id = ?");
      values.push(filter.correlationId);
    }
    if (filter.jobId !== undefined) {
      where.push("job_id = ?");
      values.push(filter.jobId);
    }
    if (filter.task !== undefined) {
      where.push("task = ?");
      values.push(filter.task);
    }
    if (filter.status !== undefined) {
      where.push("status = ?");
      values.push(checkStatus(filter.status));
    }
    if (filter.providerId !== undefined) {
      where.push("provider_id = ?");
      values.push(filter.providerId);
    }
    if (filter.modelId !== undefined) {
      where.push("model_id = ?");
      values.push(filter.modelId);
    }
    const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 100)), 1000);
    const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
    const rows = db
      .prepare(
        `SELECT * FROM ai_calls ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
         ORDER BY rowid DESC LIMIT ? OFFSET ?`,
      )
      .all(...values, limit, offset) as unknown as AiCallRow[];
    return rows.map(toRecord);
  }

  return {
    record(input) {
      const id = newId("ai");
      db.prepare(
        `INSERT INTO ai_calls
           (id, correlation_id, job_id, task, role, provider_id, model_id, mode, status, attempts,
            prompt_tokens, completion_tokens, latency_ms, started_at, finished_at, error, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.correlationId ?? null,
        input.jobId ?? null,
        input.task,
        input.role ?? null,
        input.providerId,
        input.modelId,
        input.mode,
        input.status,
        input.attempts ?? 1,
        input.promptTokens ?? null,
        input.completionTokens ?? null,
        input.latencyMs ?? null,
        input.startedAt,
        input.finishedAt ?? null,
        input.error ?? null,
        input.metadata === undefined ? null : JSON.stringify(input.metadata),
      );
      return toRecord(db.prepare("SELECT * FROM ai_calls WHERE id = ?").get(id) as unknown as AiCallRow);
    },
    get(id) {
      const row = db.prepare("SELECT * FROM ai_calls WHERE id = ?").get(id) as unknown as AiCallRow | undefined;
      return row === undefined ? undefined : toRecord(row);
    },
    list: listCalls,
    summarize(filter = {}) {
      const calls = listCalls({ ...filter, limit: 1000 });
      const byTask = new Map<string, number>();
      const byModel = new Map<string, number>();
      let promptTokens = 0;
      let completionTokens = 0;
      let latencySum = 0;
      let latencyCount = 0;
      const counts: Record<AiCallStatus, number> = { ok: 0, error: 0, cancelled: 0, rejected: 0 };
      for (const call of calls) {
        counts[call.status] += 1;
        promptTokens += call.promptTokens ?? 0;
        completionTokens += call.completionTokens ?? 0;
        if (call.latencyMs !== null) {
          latencySum += call.latencyMs;
          latencyCount += 1;
        }
        byTask.set(call.task, (byTask.get(call.task) ?? 0) + 1);
        const modelKey = `${call.providerId}/${call.modelId}`;
        byModel.set(modelKey, (byModel.get(modelKey) ?? 0) + 1);
      }
      return {
        totalCalls: calls.length,
        okCalls: counts.ok,
        errorCalls: counts.error,
        cancelledCalls: counts.cancelled,
        rejectedCalls: counts.rejected,
        promptTokens,
        completionTokens,
        averageLatencyMs: latencyCount === 0 ? null : Math.round(latencySum / latencyCount),
        byTask: [...byTask.entries()].map(([task, count]) => ({ task, calls: count })).sort((a, b) => b.calls - a.calls),
        byModel: [...byModel.entries()]
          .map(([key, count]) => {
            const [providerId, modelId] = key.split("/");
            return { providerId: providerId!, modelId: modelId!, calls: count };
          })
          .sort((a, b) => b.calls - a.calls),
      };
    },
  };
}