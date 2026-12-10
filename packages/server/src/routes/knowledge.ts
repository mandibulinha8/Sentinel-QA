import { NotFoundError } from "@sentinelqa/core";
import type { FastifyInstance } from "fastify";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

/**
 * Knowledge graph read routes (ADR-0005, instructions §4): nodes, edges and
 * neighbor subgraphs for the UI (React Flow canvas) and downstream tasks.
 */

export function registerKnowledgeRoutes(app: FastifyInstance, deps: ServerDeps): void {
  function requireKb() {
    if (deps.kb === undefined) {
      throw new ServiceUnavailableError("Knowledge base is not configured on this server");
    }
    return deps.kb;
  }

  function requireProject(projectId: string): void {
    if (deps.projects.get(projectId) === undefined) {
      throw new NotFoundError(`Project ${projectId} not found`);
    }
  }

  /** Full (bounded) graph view for one project: nodes + edges. */
  app.get("/api/projects/:projectId/kb", async (request) => {
    const kb = requireKb();
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const kind = typeof raw["kind"] === "string" ? raw["kind"] : undefined;
    const limit = typeof raw["limit"] === "string" ? Number.parseInt(raw["limit"], 10) : undefined;
    const nodes = kb.listNodes({
      projectId,
      ...(kind !== undefined ? { kind: kind as never } : {}),
      ...(limit !== undefined ? { limit } : {}),
      includeStale: raw["includeStale"] === "true",
    });
    const ids = new Set(nodes.map((node) => node.id));
    const edges = kb.listEdges({ limit: 2000 }).filter((edge) => ids.has(edge.fromId) && ids.has(edge.toId));
    return { items: nodes, edges };
  });

  /** One node with its provenance/metadata and immediate neighborhood. */
  app.get("/api/kb/nodes/:id", async (request) => {
    const kb = requireKb();
    const { id } = request.params as { id: string };
    const node = kb.getNode(id);
    if (node === undefined) throw new NotFoundError(`Knowledge node ${id} not found`);
    const neighbors = kb.neighbors(id, { direction: "both" });
    return {
      node,
      edges: neighbors.edges,
      neighbors: [...neighbors.nodes.values()],
    };
  });

  /** Project graph summary (counts per kind) for dashboards. */
  app.get("/api/projects/:projectId/kb/summary", async (request) => {
    const kb = requireKb();
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const nodes = kb.listNodes({ projectId, limit: 5000, includeStale: true });
    const byKind = new Map<string, number>();
    for (const node of nodes) {
      byKind.set(node.kind, (byKind.get(node.kind) ?? 0) + 1);
    }
    return {
      totalNodes: nodes.length,
      staleNodes: nodes.filter((node) => node.stale).length,
      byKind: [...byKind.entries()].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count),
    };
  });
}
