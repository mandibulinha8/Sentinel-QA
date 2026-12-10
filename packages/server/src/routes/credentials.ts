import { NotFoundError, ValidationError } from "@sentinelqa/core";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { ServerDeps } from "../types.js";
import { ServiceUnavailableError } from "../errors.js";

/**
 * Testing credentials per project (phase 10 extension; ADR-0007).
 *
 * Secrets are encrypted at rest by the CredentialsRepository (CryptoBox) and
 * are NEVER returned by these routes: records carry name/username/role only.
 * Secrets are revealed exclusively in-process (authenticated exploration).
 */

const createCredentialSchema = z.object({
  name: z.string().min(1),
  secret: z.string().min(1),
  username: z.string().min(1).nullable().optional(),
  role: z.string().min(1).nullable().optional(),
  environmentId: z.string().min(1).nullable().optional(),
});

const updateCredentialSchema = z
  .object({
    name: z.string().min(1).optional(),
    secret: z.string().min(1).optional(),
    username: z.string().min(1).nullable().optional(),
    role: z.string().min(1).nullable().optional(),
    environmentId: z.string().min(1).nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "At least one field is required");

export function registerCredentialRoutes(app: FastifyInstance, deps: ServerDeps): void {
  function requireCredentials() {
    if (deps.credentials === undefined) {
      throw new ServiceUnavailableError("Credentials repository is not configured on this server");
    }
    return deps.credentials;
  }

  function requireProject(projectId: string): void {
    if (deps.projects.get(projectId) === undefined) throw new NotFoundError(`Project ${projectId} not found`);
  }

  function requireCredential(projectId: string, credentialId: string) {
    const credentials = requireCredentials();
    const record = credentials.get(credentialId);
    if (record === undefined || record.projectId !== projectId) {
      throw new NotFoundError(`Credential ${credentialId} not found in project ${projectId}`);
    }
    return record;
  }

  app.get("/api/projects/:projectId/credentials", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const credentials = requireCredentials();
    return { items: credentials.listByProject(projectId) };
  });

  app.post("/api/projects/:projectId/credentials", async (request, reply) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const credentials = requireCredentials();
    const parsed = createCredentialSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError("Invalid credential payload", { details: parsed.error.issues });
    }
    const record = credentials.create({ projectId, ...parsed.data });
    void reply.status(201);
    return record;
  });

  app.put("/api/projects/:projectId/credentials/:credentialId", async (request) => {
    const { projectId, credentialId } = request.params as { projectId: string; credentialId: string };
    requireProject(projectId);
    requireCredential(projectId, credentialId);
    const credentials = requireCredentials();
    const parsed = updateCredentialSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ValidationError("Invalid credential patch", { details: parsed.error.issues });
    }
    return credentials.update(credentialId, parsed.data)!;
  });

  app.delete("/api/projects/:projectId/credentials/:credentialId", async (request, reply) => {
    const { projectId, credentialId } = request.params as { projectId: string; credentialId: string };
    requireProject(projectId);
    requireCredential(projectId, credentialId);
    const credentials = requireCredentials();
    credentials.remove(credentialId);
    void reply.status(204);
  });
}
