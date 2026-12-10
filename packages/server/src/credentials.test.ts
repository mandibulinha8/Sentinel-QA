import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createCredentialsRepository,
  createJobsRepository,
  createProjectsRepository,
  CryptoBox,
  migrate,
  openDatabase,
} from "@sentinelqa/db";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./index.js";

/**
 * Credentials routes (phase 10 extension, ADR-0007): CRUD over project
 * testing credentials. Secrets are encrypted at rest and NEVER returned by
 * the API; project scoping is enforced on every operation.
 */

const logger: SentinelLogger = createLogger({ name: "credentials-test", level: "silent" });
const MASTER_KEY = "credentials-test-master-key-0123456789";
const SECRET = "super-secret-DO-NOT-LEAK";

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  projectId: string;
}

const harnesses: Harness[] = [];

async function setup(): Promise<Harness> {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const projects = createProjectsRepository(db);
  const project = projects.create({ name: "Cred App" });
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager: undefined,
    credentials: createCredentialsRepository(db, new CryptoBox(MASTER_KEY)),
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, projectId: project.id };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    closeDatabase(harness.db);
  }
});

describe("credentials routes", () => {
  it("creates, lists, updates and deletes credentials without ever exposing the secret", async () => {
    const h = await setup();
    const created = await h.app.inject({
      method: "POST",
      url: `/api/projects/${h.projectId}/credentials`,
      payload: { name: "admin", secret: SECRET, username: "admin@app.local", role: "administrator" },
    });
    expect(created.statusCode).toBe(201);
    const record = created.json() as { id: string; name: string; username: string | null; role: string | null };
    expect(record.name).toBe("admin");
    expect(record.username).toBe("admin@app.local");
    expect(JSON.stringify(created.body)).not.toContain(SECRET);

    const list = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/credentials` });
    expect(list.statusCode).toBe(200);
    const items = (list.json() as { items: Array<{ id: string }> }).items;
    expect(items).toHaveLength(1);
    expect(list.body).not.toContain(SECRET);

    // Rotate the secret + rename: still no secret in any response.
    const updated = await h.app.inject({
      method: "PUT",
      url: `/api/projects/${h.projectId}/credentials/${record.id}`,
      payload: { name: "admin2", secret: `${SECRET}-rotated` },
    });
    expect(updated.statusCode).toBe(200);
    expect((updated.json() as { name: string }).name).toBe("admin2");
    expect(updated.body).not.toContain(SECRET);

    const removed = await h.app.inject({
      method: "DELETE",
      url: `/api/projects/${h.projectId}/credentials/${record.id}`,
    });
    expect(removed.statusCode).toBe(204);
    const afterDelete = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/credentials` });
    expect((afterDelete.json() as { items: unknown[] }).items).toHaveLength(0);
  });

  it("rejects invalid payloads", async () => {
    const h = await setup();
    const missingSecret = await h.app.inject({
      method: "POST",
      url: `/api/projects/${h.projectId}/credentials`,
      payload: { name: "no-secret" },
    });
    expect(missingSecret.statusCode).toBe(400);

    // Empty patch on an EXISTING credential → 400 (unknown ids 404 first).
    const credentials = createCredentialsRepository(h.db, new CryptoBox(MASTER_KEY));
    const record = credentials.create({ projectId: h.projectId, name: "patch-target", secret: SECRET });
    const emptyPatch = await h.app.inject({
      method: "PUT",
      url: `/api/projects/${h.projectId}/credentials/${record.id}`,
      payload: {},
    });
    expect(emptyPatch.statusCode).toBe(400);
  });

  it("enforces project scoping (foreign credential ids are 404)", async () => {
    const h = await setup();
    const other = createProjectsRepository(h.db).create({ name: "Other" });
    const credentials = createCredentialsRepository(h.db, new CryptoBox(MASTER_KEY));
    const foreign = credentials.create({ projectId: other.id, name: "foreign", secret: SECRET });

    const get = await h.app.inject({ method: "PUT", url: `/api/projects/${h.projectId}/credentials/${foreign.id}`, payload: { name: "x" } });
    expect(get.statusCode).toBe(404);
    const del = await h.app.inject({ method: "DELETE", url: `/api/projects/${h.projectId}/credentials/${foreign.id}` });
    expect(del.statusCode).toBe(404);
    // The foreign credential still exists for its own project.
    expect(credentials.get(foreign.id)).toBeDefined();
  });

  it("returns 404 for unknown projects and degrades to 501 without a credentials repository", async () => {
    const h = await setup();
    const unknown = await h.app.inject({ method: "GET", url: "/api/projects/prj_nope/credentials" });
    expect(unknown.statusCode).toBe(404);

    // A server without the credentials repository degrades cleanly.
    const db = openDatabase(":memory:");
    migrate(db);
    const parsed = parseConfig({ dataDir: "./data" });
    if (!parsed.success) throw new Error("config failed");
    const projects = createProjectsRepository(db);
    const project = projects.create({ name: "NoCred" });
    const deps: ServerDeps = {
      config: parsed.config,
      projects,
      jobs: createJobsRepository(db),
      aiCalls: createAiCallsRepository(db),
      jobManager: undefined,
      logger,
    };
    const bare = createApp(deps);
    harnesses.push({ app: bare, db, projectId: project.id });
    const res = await bare.inject({ method: "GET", url: `/api/projects/${project.id}/credentials` });
    expect(res.statusCode).toBe(501);
  });

  it("the repository reveals the secret on demand (encryption round-trip)", async () => {
    const h = await setup();
    const credentials = createCredentialsRepository(h.db, new CryptoBox(MASTER_KEY));
    const record = credentials.create({ projectId: h.projectId, name: "roundtrip", secret: SECRET });
    expect(credentials.revealSecret(record.id)).toBe(SECRET);
    // The raw database row does not contain the plaintext secret.
    const rows = h.db.prepare("SELECT secret_encrypted FROM credentials WHERE id = ?").get(record.id) as { secret_encrypted: string };
    expect(rows.secret_encrypted).not.toContain(SECRET);
    expect(JSON.parse(rows.secret_encrypted)).toMatchObject({ v: 1 });
  });
});
