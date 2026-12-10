import type { KbRepository } from "./repository.js";
import type { ContextScope, KbContext, KbEdge, KbNode, KbNodeKind, KbTask } from "./types.js";

/**
 * Selective context retrieval (instructions §4 and §18: the model must never
 * receive the whole graph). Builds a bounded, task-oriented subgraph: BFS from
 * seed nodes with caps on node count, depth and estimated tokens.
 */

const TASK_KINDS: Record<KbTask, readonly KbNodeKind[]> = {
  explore: ["page", "state", "form", "action", "element"],
  design: ["page", "state", "form", "rule", "requirement", "test_case"],
  build: ["test_case", "test", "page", "element"],
  maintain: ["bug", "test", "test_case", "change"],
  quality: ["bug", "test", "evidence"],
};

const DEFAULT_MAX_NODES = 40;
const DEFAULT_MAX_DEPTH = 2;
/** ~4 characters per token: a conservative estimate good enough for budgets. */
const CHARS_PER_TOKEN = 4;

function estimateTokens(nodes: readonly KbNode[], edges: readonly KbEdge[]): number {
  let chars = 0;
  for (const node of nodes) {
    chars += node.id.length + (node.name?.length ?? 0) + (node.urlPattern?.length ?? 0) + node.kind.length;
    if (node.metadata !== null) chars += JSON.stringify(node.metadata).length;
  }
  for (const edge of edges) {
    chars += edge.fromId.length + edge.toId.length + edge.kind.length;
  }
  return Math.ceil(chars / CHARS_PER_TOKEN);
}

export interface BuildContextOptions extends ContextScope {}

/**
 * Returns the subgraph relevant to `task`, honoring all budget caps. Nodes are
 * ordered by BFS distance from the seeds; when a cap truncates the result,
 * `truncated` is true and the caller should paginate rather than retry blindly.
 */
export function buildContext(repo: KbRepository, task: KbTask, options: BuildContextOptions = {}): KbContext {
  const maxNodes = Math.min(Math.max(1, Math.trunc(options.maxNodes ?? DEFAULT_MAX_NODES)), 500);
  const maxDepth = Math.min(Math.max(0, Math.trunc(options.maxDepth ?? DEFAULT_MAX_DEPTH)), 10);
  const maxTokens = Math.max(200, Math.trunc(options.maxTokens ?? 4000));
  const kinds = options.kinds ?? TASK_KINDS[task];
  const kindSet = new Set<KbNodeKind>(kinds);

  // Seeds: explicit ids, else page nodes, else root nodes (no parent) —
  // always scoped to one project when projectId is given.
  let seeds: KbNode[] = [];
  if (options.seedNodeIds !== undefined && options.seedNodeIds.length > 0) {
    for (const id of options.seedNodeIds) {
      const node = repo.getNode(id);
      if (node !== undefined) seeds.push(node);
    }
    if (options.projectId !== undefined) {
      seeds = seeds.filter((node) => node.projectId === options.projectId);
    }
  } else {
    seeds = repo.listNodes({
      ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
      kind: "page",
      limit: maxNodes,
    });
    if (seeds.length === 0) {
      seeds = repo
        .listNodes({
          ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
          limit: maxNodes,
        })
        .filter((node) => node.parentId === null);
    }
  }

  const visited = new Set<string>();
  const nodes: KbNode[] = [];
  const edges: KbEdge[] = [];
  const edgeKeys = new Set<string>();
  const queue: Array<{ node: KbNode; depth: number }> = [];
  for (const seed of seeds) {
    if (!visited.has(seed.id)) {
      visited.add(seed.id);
      nodes.push(seed);
      queue.push({ node: seed, depth: 0 });
    }
  }

  let truncated = false;
  while (queue.length > 0 && nodes.length < maxNodes) {
    const { node, depth } = queue.shift()!;
    if (depth >= maxDepth) continue;
    const neighbors = repo.neighbors(node.id, { direction: "both" });
    for (const edge of neighbors.edges) {
      const key = `${edge.fromId}->${edge.toId}:${edge.kind}`;
      if (edgeKeys.has(key)) continue;
      const otherId = edge.fromId === node.id ? edge.toId : edge.fromId;
      const other = neighbors.nodes.get(otherId);
      if (other === undefined) continue;
      edgeKeys.add(key);
      edges.push(edge);
      if (!visited.has(other.id) && kindSet.has(other.kind)) {
        visited.add(other.id);
        if (nodes.length >= maxNodes) {
          truncated = true;
          break;
        }
        nodes.push(other);
        queue.push({ node: other, depth: depth + 1 });
      }
    }
  }
  if (queue.length > 0) truncated = true;

  // Token budget: drop the furthest nodes until we fit.
  let estimatedTokens = estimateTokens(nodes, edges);
  while (estimatedTokens > maxTokens && nodes.length > 1) {
    // Drop nodes farthest from the seeds (they were pushed last).
    const dropped = nodes.pop()!;
    visited.delete(dropped.id);
    for (let i = edges.length - 1; i >= 0; i--) {
      const edge = edges[i]!;
      if (edge.fromId === dropped.id || edge.toId === dropped.id) {
        edgeKeys.delete(`${edge.fromId}->${edge.toId}:${edge.kind}`);
        edges.splice(i, 1);
      }
    }
    estimatedTokens = estimateTokens(nodes, edges);
    truncated = true;
  }

  // Keep only edges whose both endpoints survived (kind filters / budgets).
  const included = new Set(nodes.map((n) => n.id));
  const keptEdges = edges.filter((edge) => included.has(edge.fromId) && included.has(edge.toId));

  return { task, nodes, edges: keptEdges, estimatedTokens: estimateTokens(nodes, keptEdges), truncated };
}
