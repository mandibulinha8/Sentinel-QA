import { NotFoundError, ValidationError } from "@sentinelqa/core";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../types.js";

const createProjectSchema = z.object({
  name: z.string().min(1),
  description: z.string().nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
});

const updateProjectSchema = z
  .object({
    name: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    config: z.record(z.string(), z.unknown()).optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "At least one field is required");

export function registerProjectRoutes(app: FastifyInstance, deps: ServerDeps): void {
  app.get("/api/projects", async () => {
    return { items: deps.projects.list() };
  });

  app.post("/api/projects", async (request, reply) => {
    const parsed = createProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError("Invalid project payload", { details: parsed.error.issues });
    }
    const project = deps.projects.create(parsed.data);
    void reply.status(201);
    return project;
  });

  app.get("/api/projects/:id", async (request) => {
    const { id } = request.params as { id: string };
    const project = deps.projects.get(id);
    if (project === undefined) throw new NotFoundError(`Project ${id} not found`);
    return project;
  });

  app.put("/api/projects/:id", async (request) => {
    const { id } = request.params as { id: string };
    const parsed = updateProjectSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError("Invalid project payload", { details: parsed.error.issues });
    }
    const project = deps.projects.update(id, parsed.data);
    if (project === undefined) throw new NotFoundError(`Project ${id} not found`);
    return project;
  });

  app.delete("/api/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const removed = deps.projects.remove(id);
    if (!removed) throw new NotFoundError(`Project ${id} not found`);
    void reply.status(204);
  });
}