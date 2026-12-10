import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createJobsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
  type ProjectsRepository,
} from "@sentinelqa/db";
import { createKbRepository, type KbRepository } from "@sentinelqa/kb";
import { JobManager } from "@sentinelqa/runtime";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./app.js";

/** Knowledge graph routes (phase 3): real repository data over real HTTP. */

const logger: SentinelLogger = createLogger({ name: "kb-test", level: "silent" });

interface Harness {
  app: FastifyInstance;
  db: ReturnType<typeof openDatabase>;
  jobManager: JobManager;
  projects: ProjectsRepository;
  kb: KbRepository;
  projectId: string;
}

const harnesses: Harness[] = [];

function setup(withKb = true): Harness {
  const db = openDatabase(":memory:");
  migrate(db);
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed to parse");
  const jobManager = new JobManager({ jobs: createJobsRepository(db), checkpointPollMs: 5, stopTimeoutMs: 200, logger });
  const projects = createProjectsRepository(db);
  const kb = createKbRepository(db);
  const project = projects.create({ name: "Graph App", description: "" });
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager,
    ...(withKb ? { kb } : {}),
    logger,
  };
  const harness: Harness = { app: createApp(deps), db, jobManager, projects, kb, projectId: project.id };
  harnesses.push(harness);
  return harness;
}

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.app.close();
    await harness.jobManager.stop();
    closeDatabase(harness.db);
  }
});

describe("knowledge graph routes", () => {
  it("serves the project graph (nodes + edges)", async () => {
    const h = setup();
    const app = h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "Home", urlPattern: "/", fingerprint: "page:/", provenance: "observed" }).node;
    const state = h.kb.upsertNode({ kind: "state", projectId: h.projectId, name: "Home state", fingerprint: "fp1", provenance: "observed" }).node;
    h.kb.connectEdge({ projectId: h.projectId, fromId: app.id, toId: state.id, kind: "contains", provenance: "observed" });

    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb` });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { items: Array<{ id: string }>; edges: Array<{ kind: string }> };
    expect(body.items).toHaveLength(2);
    expect(body.edges).toHaveLength(1);
    expect(body.edges[0]?.kind).toBe("contains");
  });

  it("scopes the graph and the summary to the requested project (no cross-project leakage)", async () => {
    const h = setup();
    const other = h.projects.create({ name: "Other App", description: "" });
    h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "My page", fingerprint: "p-mine", provenance: "observed" });
    h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "My state", fingerprint: "s-mine", provenance: "observed" });
    h.kb.upsertNode({ kind: "page", projectId: other.id, name: "Their page", fingerprint: "p-theirs", provenance: "observed" });

    const graph = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb?limit=5000` });
    const graphBody = graph.json() as { items: Array<{ name: string }> };
    expect(graphBody.items).toHaveLength(2);
    expect(graphBody.items.every((node) => node.name !== "Their page")).toBe(true);

    const summary = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb/summary` });
    const summaryBody = summary.json() as { totalNodes: number };
    expect(summaryBody.totalNodes).toBe(2);

    const otherSummary = await h.app.inject({ method: "GET", url: `/api/projects/${other.id}/kb/summary` });
    expect((otherSummary.json() as { totalNodes: number }).totalNodes).toBe(1);
  });

  it("filters nodes by kind and respects includeStale", async () => {
    const h = setup();
    h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "Home", fingerprint: "p1", provenance: "observed" });
    const state = h.kb.upsertNode({ kind: "state", projectId: h.projectId, name: "S", fingerprint: "s1", provenance: "observed" }).node;
    h.kb.markStale([state.id], true);

    const pages = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb?kind=page` });
    const pagesBody = pages.json() as { items: Array<{ kind: string }> };
    expect(pagesBody.items).toHaveLength(1);
    expect(pagesBody.items[0]?.kind).toBe("page");

    const statesHidden = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb?kind=state` });
    expect((statesHidden.json() as { items: unknown[] }).items).toHaveLength(0); // stale excluded by default

    const statesShown = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb?kind=state&includeStale=true` });
    expect((statesShown.json() as { items: unknown[] }).items).toHaveLength(1);
  });

  it("serves a node with its neighborhood", async () => {
    const h = setup();
    const page = h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "P", fingerprint: "p", provenance: "observed" }).node;
    const state = h.kb.upsertNode({ kind: "state", projectId: h.projectId, name: "S", fingerprint: "s", provenance: "observed" }).node;
    h.kb.connectEdge({ projectId: h.projectId, fromId: page.id, toId: state.id, kind: "contains", provenance: "observed" });

    const response = await h.app.inject({ method: "GET", url: `/api/kb/nodes/${state.id}` });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { node: { id: string }; edges: unknown[]; neighbors: Array<{ id: string }> };
    expect(body.node.id).toBe(state.id);
    expect(body.edges).toHaveLength(1);
    expect(body.neighbors.some((node) => node.id === page.id)).toBe(true);
  });

  it("summarizes the graph by kind", async () => {
    const h = setup();
    h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "A", fingerprint: "a", provenance: "observed" });
    h.kb.upsertNode({ kind: "page", projectId: h.projectId, name: "B", fingerprint: "b", provenance: "observed" });
    h.kb.upsertNode({ kind: "form", projectId: h.projectId, name: "F", fingerprint: "f", provenance: "observed" });

    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb/summary` });
    expect(response.statusCode).toBe(200);
    const body = response.json() as { totalNodes: number; byKind: Array<{ kind: string; count: number }> };
    expect(body.totalNodes).toBe(3);
    const pages = body.byKind.find((entry) => entry.kind === "page");
    expect(pages?.count).toBe(2);
  });

  it("returns 404 for unknown projects and nodes", async () => {
    const h = setup();
    const unknownProject = await h.app.inject({ method: "GET", url: "/api/projects/prj_nope/kb" });
    expect(unknownProject.statusCode).toBe(404);
    const unknownNode = await h.app.inject({ method: "GET", url: "/api/kb/nodes/nd_nope" });
    expect(unknownNode.statusCode).toBe(404);
  });

  it("returns 501 when no knowledge base is configured", async () => {
    const h = setup(false);
    const response = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/kb` });
    expect(response.statusCode).toBe(501);
  });
});
