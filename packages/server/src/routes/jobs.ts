import { NotFoundError, ValidationError, jobKindSchema, jobStatusSchema, type JobKind, type JobStatus } from "@sentinelqa/core";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

const submitJobSchema = z.object({
  kind: jobKindSchema,
  projectId: z.string().min(1).nullable().optional(),
  params: z.unknown().optional(),
  budget: z
    .object({
      maxActions: z.number().int().positive().optional(),
      maxMinutes: z.number().int().positive().optional(),
      maxTokens: z.number().int().positive().optional(),
      maxDepth: z.number().int().positive().optional(),
    })
    .optional(),
});

function requireManager(deps: ServerDeps) {
  if (deps.jobManager === undefined) {
    throw new ServiceUnavailableError("Job manager is not configured on this server");
  }
  return deps.jobManager;
}

function requireJob(deps: ServerDeps, id: string) {
  const record = deps.jobs.get(id);
  if (record === undefined) throw new NotFoundError(`Job ${id} not found`);
  return record;
}

function parseListQuery(query: unknown): { status?: JobStatus; kind?: JobKind; projectId?: string; limit?: number; offset?: number } {
  const raw = (query ?? {}) as Record<string, unknown>;
  const filter: { status?: JobStatus; kind?: JobKind; projectId?: string; limit?: number; offset?: number } = {};
  if (typeof raw["status"] === "string") {
    const parsed = jobStatusSchema.safeParse(raw["status"]);
    if (!parsed.success) throw new ValidationError(`Invalid job status filter: ${raw["status"]}`);
    filter.status = parsed.data;
  }
  if (typeof raw["kind"] === "string") {
    const parsed = jobKindSchema.safeParse(raw["kind"]);
    if (!parsed.success) throw new ValidationError(`Invalid job kind filter: ${raw["kind"]}`);
    filter.kind = parsed.data;
  }
  if (typeof raw["projectId"] === "string" && raw["projectId"] !== "") filter.projectId = raw["projectId"];
  if (typeof raw["limit"] === "string") filter.limit = Number.parseInt(raw["limit"], 10);
  if (typeof raw["offset"] === "string") filter.offset = Number.parseInt(raw["offset"], 10);
  return filter;
}

export function registerJobRoutes(app: FastifyInstance, deps: ServerDeps): void {
  app.get("/api/jobs", async (request) => {
    const filter = parseListQuery(request.query);
    return { items: deps.jobs.list(filter) };
  });

  app.post("/api/jobs", async (request, reply) => {
    const manager = requireManager(deps);
    const parsed = submitJobSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError("Invalid job submission", { details: parsed.error.issues });
    }
    const input = parsed.data;
    const job = manager.submit({
      kind: input.kind,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.params !== undefined ? { params: input.params } : {}),
      ...(input.budget !== undefined ? { budget: input.budget } : {}),
    });
    void reply.status(201);
    return job;
  });

  app.get("/api/jobs/:id", async (request) => {
    const { id } = request.params as { id: string };
    return requireJob(deps, id);
  });

  app.get("/api/jobs/:id/events", async (request) => {
    const { id } = request.params as { id: string };
    requireJob(deps, id);
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const limit = typeof raw["limit"] === "string" ? Number.parseInt(raw["limit"], 10) : undefined;
    return { items: deps.jobs.listEvents(id, limit) };
  });

  app.post("/api/jobs/:id/pause", async (request) => {
    const manager = requireManager(deps);
    const { id } = request.params as { id: string };
    requireJob(deps, id);
    return manager.pause(id);
  });

  app.post("/api/jobs/:id/resume", async (request) => {
    const manager = requireManager(deps);
    const { id } = request.params as { id: string };
    requireJob(deps, id);
    return manager.resume(id);
  });

  app.post("/api/jobs/:id/cancel", async (request) => {
    const manager = requireManager(deps);
    const { id } = request.params as { id: string };
    requireJob(deps, id);
    return manager.cancel(id);
  });

  /**
   * Full trace export (ADR-0009): job record + all events + all persisted AI
   * calls correlated with the job, one JSON object per line.
   */
  app.get("/api/jobs/:id/trace.jsonl", async (request, reply) => {
    const { id } = request.params as { id: string };
    const job = requireJob(deps, id);
    const lines: string[] = [JSON.stringify({ type: "job", record: job })];
    for (const event of deps.jobs.listEvents(id, 1000)) {
      lines.push(JSON.stringify({ type: "event", record: event }));
    }
    for (const call of deps.aiCalls.list({ jobId: id, limit: 1000 })) {
      lines.push(JSON.stringify({ type: "ai_call", record: call }));
    }
    void reply
      .header("content-type", "application/x-ndjson; charset=utf-8")
      .status(200)
      .send(`${lines.join("\n")}\n`);
  });
}