import { ValidationError } from "@sentinelqa/core";
import type { AiCallStatus } from "@sentinelqa/db";
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../types.js";

const AI_CALL_STATUSES = ["ok", "error", "cancelled", "rejected"] as const;

function parseQuery(query: unknown): {
  correlationId?: string;
  jobId?: string;
  task?: string;
  status?: AiCallStatus;
  providerId?: string;
  modelId?: string;
  limit?: number;
  offset?: number;
} {
  const raw = (query ?? {}) as Record<string, unknown>;
  const filter: ReturnType<typeof parseQuery> = {};
  if (typeof raw["correlationId"] === "string" && raw["correlationId"] !== "") filter.correlationId = raw["correlationId"];
  if (typeof raw["jobId"] === "string" && raw["jobId"] !== "") filter.jobId = raw["jobId"];
  if (typeof raw["task"] === "string" && raw["task"] !== "") filter.task = raw["task"];
  if (typeof raw["status"] === "string") {
    if (!(AI_CALL_STATUSES as readonly string[]).includes(raw["status"])) {
      throw new ValidationError(`Invalid ai call status filter: ${raw["status"]}`);
    }
    filter.status = raw["status"] as AiCallStatus;
  }
  if (typeof raw["providerId"] === "string" && raw["providerId"] !== "") filter.providerId = raw["providerId"];
  if (typeof raw["modelId"] === "string" && raw["modelId"] !== "") filter.modelId = raw["modelId"];
  if (typeof raw["limit"] === "string") filter.limit = Number.parseInt(raw["limit"], 10);
  if (typeof raw["offset"] === "string") filter.offset = Number.parseInt(raw["offset"], 10);
  return filter;
}

export function registerAiActivityRoutes(app: FastifyInstance, deps: ServerDeps): void {
  app.get("/api/ai-activity", async (request) => {
    const filter = parseQuery(request.query);
    return { items: deps.aiCalls.list(filter) };
  });

  app.get("/api/ai-activity/summary", async (request) => {
    const { limit: _limit, offset: _offset, ...filter } = parseQuery(request.query);
    void _limit;
    void _offset;
    return deps.aiCalls.summarize(filter);
  });
}