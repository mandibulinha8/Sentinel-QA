import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ValidationError, newId } from "@sentinelqa/core";
import type {
  ConnectEdgeInput,
  ConnectEdgeResult,
  KbEdge,
  KbEdgeKind,
  KbNode,
  KbNodeKind,
  ListEdgesFilter,
  ListNodesFilter,
  NeighborsOptions,
  NeighborsResult,
  UpsertNodeInput,
  UpsertNodeResult,
} from "./types.js";

/**
 * Relational knowledge graph persistence (ADR-0005, instructions §4).
 *
 * Nodes and edges live in `kb_nodes` / `kb_edges`. Upserts deduplicate on
 * (projectId, kind, fingerprint) so re-exploration refreshes instead of
 * duplicating. Provenance is never downgraded: automation cannot silently
 * rewrite a human-approved fact (§9 oracle management).
 */

const PROVENANCE_RANK: Record<string, number> = { observed: 0, inferred: 1, documented: 2, approved: 3 };
const KINDS = new Set<KbNodeKind>([
  "application", "module", "page", "state", "component", "element", "form", "action",
  "endpoint", "role", "precondition", "rule", "requirement", "test_case", "test",
  "bug", "evidence", "change",
]);
const EDGE_KINDS = new Set<KbEdgeKind>([
  "contains", "belongs_to", "transitions_to", "triggered_by", "submits", "targets",
  "observed_at", "documents", "tests", "evidences", "duplicate_of",
]);

interface NodeRow {
  id: string;
  kind: string;
  project_id: string | null;
  parent_id: string | null;
  name: string | null;
  url_pattern: string | null;
  fingerprint: string | null;
  metadata: string | null;
  provenance: string;
  verified_at: string | null;
  stale: number;
  created_at: string;
  updated_at: string;
}

interface EdgeRow {
  id: string;
  project_id: string;
  from_id: string;
  to_id: string;
  kind: string;
  metadata: string | null;
  provenance: string;
  created_at: string;
}

function toNode(row: NodeRow): KbNode {
  return {
    id: row.id,
    kind: row.kind as KbNodeKind,
    projectId: row.project_id,
    parentId: row.parent_id,
    name: row.name,
    urlPattern: row.url_pattern,
    fingerprint: row.fingerprint,
    metadata: row.metadata === null ? null : (JSON.parse(row.metadata) as Record<string, unknown>),
    provenance: row.provenance as KbNode["provenance"],
    verifiedAt: row.verified_at,
    stale: row.stale === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toEdge(row: EdgeRow): KbEdge {
  return {
    id: row.id,
    projectId: row.project_id,
    fromId: row.from_id,
    toId: row.to_id,
    kind: row.kind as KbEdgeKind,
    metadata: row.metadata === null ? null : (JSON.parse(row.metadata) as Record<string, unknown>),
    provenance: row.provenance as KbEdge["provenance"],
    createdAt: row.created_at,
  };
}

export interface KbRepository {
  upsertNode(input: UpsertNodeInput): UpsertNodeResult;
  getNode(id: string): KbNode | undefined;
  findByFingerprint(projectId: string | null, kind: KbNodeKind, fingerprint: string): KbNode | undefined;
  /** All nodes of a kind sharing one url_pattern (state churn detection). */
  findByUrlPattern(projectId: string, kind: KbNodeKind, urlPattern: string): KbNode[];
  listNodes(filter?: ListNodesFilter): KbNode[];
  countNodes(filter?: Omit<ListNodesFilter, "limit" | "offset">): number;
  connectEdge(input: ConnectEdgeInput): ConnectEdgeResult;
  getEdge(id: string): KbEdge | undefined;
  listEdges(filter?: ListEdgesFilter): KbEdge[];
  neighbors(nodeId: string, options?: NeighborsOptions): NeighborsResult;
  /** Mark nodes stale (fingerprint no longer matches latest observation). */
  markStale(ids: readonly string[], stale: boolean): number;
  /** Record a successful re-verification (clears stale, updates verifiedAt). */
  markVerified(ids: readonly string[], verifiedAt?: string): number;
  deleteNode(id: string): boolean;
  /** Delete every node of a project (edges cascade). */
  deleteProjectGraph(projectId: string): number;
}

export function createKbRepository(db: DatabaseSync): KbRepository {
  const now = (): string => new Date().toISOString();

  function checkKind(value: string): void {
    if (!KINDS.has(value as KbNodeKind)) throw new ValidationError(`Invalid kb node kind: ${value}`);
  }
  function checkEdgeKind(value: string): void {
    if (!EDGE_KINDS.has(value as KbEdgeKind)) throw new ValidationError(`Invalid kb edge kind: ${value}`);
  }

  function selectNode(where: string, values: SQLInputValue[]): NodeRow | undefined {
    return db.prepare(`SELECT * FROM kb_nodes WHERE ${where}`).get(...values) as unknown as NodeRow | undefined;
  }

  function fetchNode(id: string): KbNode | undefined {
    const row = selectNode("id = ?", [id]);
    return row === undefined ? undefined : toNode(row);
  }

  return {
    upsertNode(input) {
      checkKind(input.kind);
      const timestamp = now();
      const fingerprint = input.fingerprint ?? null;
      // Deduplication: nodes carrying a fingerprint are unique per (project, kind).
      const existing =
        fingerprint === null
          ? undefined
          : selectNode("project_id IS ? AND kind = ? AND fingerprint = ?", [
              input.projectId ?? null,
              input.kind,
              fingerprint,
            ]);
      if (existing !== undefined) {
        const existingRank = PROVENANCE_RANK[existing.provenance] ?? 0;
        const nextRank = PROVENANCE_RANK[input.provenance] ?? 0;
        // Automation may refine provenance upward but never downgrade approved facts.
        const provenance = nextRank > existingRank ? input.provenance : existing.provenance;
        const mergedMetadata =
          input.metadata === undefined || input.metadata === null
            ? existing.metadata
            : JSON.stringify({
                ...(existing.metadata === null ? {} : (JSON.parse(existing.metadata) as Record<string, unknown>)),
                ...input.metadata,
              });
        db.prepare(
          `UPDATE kb_nodes SET parent_id = ?, name = ?, url_pattern = ?, metadata = ?, provenance = ?,
             verified_at = ?, stale = 0, updated_at = ? WHERE id = ?`,
        ).run(
          input.parentId === undefined ? existing.parent_id : input.parentId,
          input.name === undefined ? existing.name : input.name,
          input.urlPattern === undefined ? existing.url_pattern : input.urlPattern,
          mergedMetadata,
          provenance,
          timestamp,
          timestamp,
          existing.id,
        );
        return { node: toNode(selectNode("id = ?", [existing.id]) as NodeRow), created: false };
      }
      const id = newId("nd");
      db.prepare(
        `INSERT INTO kb_nodes
           (id, kind, project_id, parent_id, name, url_pattern, fingerprint, metadata, provenance,
            verified_at, stale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        id,
        input.kind,
        input.projectId ?? null,
        input.parentId ?? null,
        input.name ?? null,
        input.urlPattern ?? null,
        fingerprint,
        input.metadata === undefined || input.metadata === null ? null : JSON.stringify(input.metadata),
        input.provenance,
        fingerprint === null ? null : timestamp,
        timestamp,
        timestamp,
      );
      return { node: toNode(selectNode("id = ?", [id]) as NodeRow), created: true };
    },
    getNode(id) {
      return fetchNode(id);
    },
    findByFingerprint(projectId, kind, fingerprint) {
      const row = selectNode("project_id IS ? AND kind = ? AND fingerprint = ?", [projectId, kind, fingerprint]);
      return row === undefined ? undefined : toNode(row);
    },
    findByUrlPattern(projectId, kind, urlPattern) {
      checkKind(kind);
      const rows = db
        .prepare("SELECT * FROM kb_nodes WHERE project_id = ? AND kind = ? AND url_pattern = ? ORDER BY created_at ASC")
        .all(projectId, kind, urlPattern) as unknown as NodeRow[];
      return rows.map(toNode);
    },
    listNodes(filter = {}) {
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (filter.projectId !== undefined) {
        where.push("project_id = ?");
        values.push(filter.projectId);
      }
      if (filter.kind !== undefined) {
        checkKind(filter.kind);
        where.push("kind = ?");
        values.push(filter.kind);
      }
      if (filter.parentId !== undefined) {
        where.push("parent_id = ?");
        values.push(filter.parentId);
      }
      if (!filter.includeStale) where.push("stale = 0");
      const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 200)), 2000);
      const offset = Math.max(0, Math.trunc(filter.offset ?? 0));
      const rows = db
        .prepare(
          `SELECT * FROM kb_nodes ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?`,
        )
        .all(...values, limit, offset) as unknown as NodeRow[];
      return rows.map(toNode);
    },
    countNodes(filter = {}) {
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (filter.projectId !== undefined) {
        where.push("project_id = ?");
        values.push(filter.projectId);
      }
      if (filter.kind !== undefined) {
        checkKind(filter.kind);
        where.push("kind = ?");
        values.push(filter.kind);
      }
      if (filter.parentId !== undefined) {
        where.push("parent_id = ?");
        values.push(filter.parentId);
      }
      if (!filter.includeStale) where.push("stale = 0");
      const row = db
        .prepare(`SELECT COUNT(*) AS n FROM kb_nodes ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}`)
        .get(...values) as { n: number | bigint } | undefined;
      return row === undefined ? 0 : Number(row.n);
    },
    connectEdge(input) {
      checkEdgeKind(input.kind);
      const existing = db
        .prepare("SELECT * FROM kb_edges WHERE project_id = ? AND from_id = ? AND to_id = ? AND kind = ?")
        .get(input.projectId, input.fromId, input.toId, input.kind) as unknown as EdgeRow | undefined;
      if (existing !== undefined) {
        const existingRank = PROVENANCE_RANK[existing.provenance] ?? 0;
        const nextRank = PROVENANCE_RANK[input.provenance] ?? 0;
        const provenance = nextRank > existingRank ? input.provenance : existing.provenance;
        const metadata =
          input.metadata === undefined || input.metadata === null
            ? existing.metadata
            : JSON.stringify(input.metadata);
        db.prepare("UPDATE kb_edges SET metadata = ?, provenance = ? WHERE id = ?").run(metadata, provenance, existing.id);
        return { edge: toEdge(db.prepare("SELECT * FROM kb_edges WHERE id = ?").get(existing.id) as unknown as EdgeRow), created: false };
      }
      const id = newId("kbe");
      db.prepare(
        "INSERT INTO kb_edges (id, project_id, from_id, to_id, kind, metadata, provenance, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        id,
        input.projectId,
        input.fromId,
        input.toId,
        input.kind,
        input.metadata === undefined || input.metadata === null ? null : JSON.stringify(input.metadata),
        input.provenance,
        now(),
      );
      return { edge: toEdge(db.prepare("SELECT * FROM kb_edges WHERE id = ?").get(id) as unknown as EdgeRow), created: true };
    },
    getEdge(id) {
      const row = db.prepare("SELECT * FROM kb_edges WHERE id = ?").get(id) as unknown as EdgeRow | undefined;
      return row === undefined ? undefined : toEdge(row);
    },
    listEdges(filter = {}) {
      const where: string[] = [];
      const values: SQLInputValue[] = [];
      if (filter.fromId !== undefined) {
        where.push("from_id = ?");
        values.push(filter.fromId);
      }
      if (filter.toId !== undefined) {
        where.push("to_id = ?");
        values.push(filter.toId);
      }
      if (filter.kind !== undefined) {
        checkEdgeKind(filter.kind);
        where.push("kind = ?");
        values.push(filter.kind);
      }
      const limit = Math.min(Math.max(1, Math.trunc(filter.limit ?? 500)), 5000);
      const rows = db
        .prepare(
          `SELECT * FROM kb_edges ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY created_at ASC, id ASC LIMIT ?`,
        )
        .all(...values, limit) as unknown as EdgeRow[];
      return rows.map(toEdge);
    },
    neighbors(nodeId, options = {}) {
      const direction = options.direction ?? "both";
      const clauses: string[] = [];
      const edgeValues: SQLInputValue[] = [];
      if (direction === "out") {
        clauses.push("from_id = ?");
        edgeValues.push(nodeId);
      } else if (direction === "in") {
        clauses.push("to_id = ?");
        edgeValues.push(nodeId);
      } else {
        clauses.push("(from_id = ? OR to_id = ?)");
        edgeValues.push(nodeId, nodeId);
      }
      if (options.kind !== undefined) {
        checkEdgeKind(options.kind);
        clauses.push("kind = ?");
        edgeValues.push(options.kind);
      }
      const rows = db
        .prepare(`SELECT * FROM kb_edges WHERE ${clauses.join(" AND ")} ORDER BY created_at ASC LIMIT 2000`)
        .all(...edgeValues) as unknown as EdgeRow[];
      const edges = rows.map(toEdge);
      const nodeIds = new Set<string>();
      for (const edge of edges) {
        nodeIds.add(edge.fromId);
        nodeIds.add(edge.toId);
      }
      const nodes = new Map<string, KbNode>();
      for (const id of nodeIds) {
        const node = fetchNode(id);
        if (node !== undefined) nodes.set(id, node);
      }
      return { edges, nodes };
    },
    markStale(ids, stale) {
      if (ids.length === 0) return 0;
      const placeholders = ids.map(() => "?").join(", ");
      const result = db
        .prepare(`UPDATE kb_nodes SET stale = ?, updated_at = ? WHERE id IN (${placeholders})`)
        .run(stale ? 1 : 0, now(), ...ids);
      return Number(result.changes);
    },
    markVerified(ids, verifiedAt) {
      if (ids.length === 0) return 0;
      const timestamp = verifiedAt ?? now();
      const placeholders = ids.map(() => "?").join(", ");
      const result = db
        .prepare(`UPDATE kb_nodes SET stale = 0, verified_at = ?, updated_at = ? WHERE id IN (${placeholders})`)
        .run(timestamp, timestamp, ...ids);
      return Number(result.changes);
    },
    deleteNode(id) {
      const result = db.prepare("DELETE FROM kb_nodes WHERE id = ?").run(id);
      return Number(result.changes) > 0;
    },
    deleteProjectGraph(projectId) {
      const result = db.prepare("DELETE FROM kb_nodes WHERE project_id = ?").run(projectId);
      return Number(result.changes);
    },
  };
}
