import { z } from "zod";
import type { ProvenanceSource } from "@sentinelqa/core";

/** Knowledge graph contracts (ADR-0005, instructions §4). */

export const kbNodeKindSchema = z.enum([
  "application",
  "module",
  "page",
  "state",
  "component",
  "element",
  "form",
  "action",
  "endpoint",
  "role",
  "precondition",
  "rule",
  "requirement",
  "test_case",
  "test",
  "bug",
  "evidence",
  "change",
]);
export type KbNodeKind = z.infer<typeof kbNodeKindSchema>;

export const kbEdgeKindSchema = z.enum([
  "contains",
  "belongs_to",
  "transitions_to",
  "triggered_by",
  "submits",
  "targets",
  "observed_at",
  "documents",
  "tests",
  "evidences",
  "duplicate_of",
]);
export type KbEdgeKind = z.infer<typeof kbEdgeKindSchema>;

export interface KbNode {
  id: string;
  kind: KbNodeKind;
  projectId: string | null;
  parentId: string | null;
  name: string | null;
  urlPattern: string | null;
  fingerprint: string | null;
  metadata: Record<string, unknown> | null;
  provenance: ProvenanceSource;
  verifiedAt: string | null;
  stale: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KbEdge {
  id: string;
  projectId: string;
  fromId: string;
  toId: string;
  kind: KbEdgeKind;
  metadata: Record<string, unknown> | null;
  provenance: ProvenanceSource;
  createdAt: string;
}

export interface UpsertNodeInput {
  kind: KbNodeKind;
  projectId?: string | null;
  parentId?: string | null;
  name?: string | null;
  urlPattern?: string | null;
  fingerprint?: string | null;
  metadata?: Record<string, unknown> | null;
  provenance: ProvenanceSource;
}

export interface UpsertNodeResult {
  node: KbNode;
  /** True when a new node was created; false when an existing one was refreshed. */
  created: boolean;
}

export interface ConnectEdgeInput {
  projectId: string;
  fromId: string;
  toId: string;
  kind: KbEdgeKind;
  provenance: ProvenanceSource;
  metadata?: Record<string, unknown> | null;
}

export interface ConnectEdgeResult {
  edge: KbEdge;
  created: boolean;
}

export interface ListNodesFilter {
  /** Scope to one project's nodes (knowledge graphs are per-project). */
  projectId?: string;
  kind?: KbNodeKind;
  parentId?: string;
  includeStale?: boolean;
  limit?: number;
  offset?: number;
}

export interface ListEdgesFilter {
  fromId?: string;
  toId?: string;
  kind?: KbEdgeKind;
  limit?: number;
}

export interface NeighborsOptions {
  direction?: "out" | "in" | "both";
  kind?: KbEdgeKind;
}

export interface NeighborsResult {
  edges: KbEdge[];
  nodes: Map<string, KbNode>;
}

/** Task types for selective context retrieval (§4: never the full graph). */
export const kbTaskSchema = z.enum(["explore", "design", "build", "maintain", "quality"]);
export type KbTask = z.infer<typeof kbTaskSchema>;

export interface ContextScope {
  /** Scope retrieval to one project's subgraph (knowledge is per-project). */
  projectId?: string;
  /** Maximum nodes returned (default 40). */
  maxNodes?: number;
  /** Maximum BFS depth from the seeds (default 2). */
  maxDepth?: number;
  /** Token budget, estimated at ~4 characters per token (default 4000). */
  maxTokens?: number;
  /** Restrict returned node kinds (default: task-specific kinds). */
  kinds?: KbNodeKind[];
  /** Explicit seeds (default: page nodes, or root nodes when there are none). */
  seedNodeIds?: string[];
}

export interface KbContext {
  task: KbTask;
  nodes: KbNode[];
  edges: KbEdge[];
  estimatedTokens: number;
  truncated: boolean;
}
