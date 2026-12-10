import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  createProjectsRepository,
  migrate,
  openDatabase,
} from "@sentinelqa/db";
import { ValidationError } from "@sentinelqa/core";
import { createKbRepository, type KbRepository } from "./repository.js";

/** Knowledge graph repository (ADR-0005): dedup, provenance, staleness, edges. */

let db: DatabaseSync;
let repo: KbRepository;
let projectId: string;
let otherProjectId: string;

beforeEach(() => {
  db = openDatabase();
  migrate(db);
  const projects = createProjectsRepository(db);
  projectId = projects.create({ name: "Reference App", description: "" }).id;
  otherProjectId = projects.create({ name: "Other", description: "" }).id;
  repo = createKbRepository(db);
});

afterEach(() => {
  closeDatabase(db);
});

describe("kb repository — nodes", () => {
  it("creates nodes and reads them back", () => {
    const { node, created } = repo.upsertNode({
      kind: "page",
      projectId,
      name: "Customers",
      urlPattern: "/customers",
      fingerprint: "fp_customers",
      metadata: { route: "/customers" },
      provenance: "observed",
    });
    expect(created).toBe(true);
    expect(node.id).toMatch(/^nd_/);
    expect(node.stale).toBe(false);
    expect(node.verifiedAt).not.toBeNull();
    const fetched = repo.getNode(node.id);
    expect(fetched?.name).toBe("Customers");
    expect(fetched?.metadata).toEqual({ route: "/customers" });
  });

  it("deduplicates on (project, kind, fingerprint) and refreshes instead of duplicating", () => {
    const first = repo.upsertNode({ kind: "page", projectId, fingerprint: "fp1", name: "v1", provenance: "observed" });
    const second = repo.upsertNode({ kind: "page", projectId, fingerprint: "fp1", name: "v2", provenance: "observed" });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.node.id).toBe(first.node.id);
    expect(second.node.name).toBe("v2");
    expect(repo.countNodes({ kind: "page" })).toBe(1);
  });

  it("does not deduplicate across projects", () => {
    const a = repo.upsertNode({ kind: "page", projectId, fingerprint: "same", provenance: "observed" });
    const b = repo.upsertNode({ kind: "page", projectId: otherProjectId, fingerprint: "same", provenance: "observed" });
    expect(a.node.id).not.toBe(b.node.id);
  });

  it("never deduplicates nodes without a fingerprint", () => {
    repo.upsertNode({ kind: "bug", projectId, name: "Bug A", provenance: "observed" });
    repo.upsertNode({ kind: "bug", projectId, name: "Bug A", provenance: "observed" });
    expect(repo.countNodes({ kind: "bug" })).toBe(2);
  });

  it("merges metadata on refresh", () => {
    repo.upsertNode({ kind: "form", projectId, fingerprint: "f", metadata: { a: 1, b: 2 }, provenance: "observed" });
    const { node } = repo.upsertNode({ kind: "form", projectId, fingerprint: "f", metadata: { b: 3, c: 4 }, provenance: "observed" });
    expect(node.metadata).toEqual({ a: 1, b: 3, c: 4 });
  });

  it("never downgrades provenance below approved", () => {
    repo.upsertNode({ kind: "rule", projectId, fingerprint: "r", provenance: "approved" });
    const { node } = repo.upsertNode({ kind: "rule", projectId, fingerprint: "r", provenance: "observed" });
    expect(node.provenance).toBe("approved");
  });

  it("upgrades provenance when the new source is stronger", () => {
    repo.upsertNode({ kind: "rule", projectId, fingerprint: "r", provenance: "observed" });
    const upgraded = repo.upsertNode({ kind: "rule", projectId, fingerprint: "r", provenance: "documented" });
    expect(upgraded.node.provenance).toBe("documented");
  });

  it("marks nodes stale and verified in bulk", () => {
    const a = repo.upsertNode({ kind: "state", projectId, fingerprint: "s1", provenance: "observed" }).node;
    const b = repo.upsertNode({ kind: "state", projectId, fingerprint: "s2", provenance: "observed" }).node;
    expect(repo.markStale([a.id], true)).toBe(1);
    expect(repo.getNode(a.id)?.stale).toBe(true);
    // Stale nodes are hidden from default listings.
    expect(repo.listNodes({ kind: "state" })).toHaveLength(1);
    expect(repo.listNodes({ kind: "state", includeStale: true })).toHaveLength(2);
    expect(repo.markVerified([a.id, b.id])).toBe(2);
    expect(repo.getNode(a.id)?.stale).toBe(false);
    expect(repo.getNode(a.id)?.verifiedAt).not.toBeNull();
  });

  it("rejects invalid kinds", () => {
    expect(() => repo.upsertNode({ kind: "banana" as never, projectId, provenance: "observed" })).toThrow(ValidationError);
  });

  it("finds nodes by fingerprint", () => {
    const created = repo.upsertNode({ kind: "page", projectId, fingerprint: "fp_x", provenance: "observed" }).node;
    expect(repo.findByFingerprint(projectId, "page", "fp_x")?.id).toBe(created.id);
    expect(repo.findByFingerprint(otherProjectId, "page", "fp_x")).toBeUndefined();
  });

  it("scopes listNodes/countNodes by project (graphs are per-project)", () => {
    repo.upsertNode({ kind: "page", projectId, name: "Mine", fingerprint: "p1", provenance: "observed" });
    repo.upsertNode({ kind: "page", projectId, name: "Mine too", fingerprint: "p2", provenance: "observed" });
    repo.upsertNode({ kind: "page", projectId: otherProjectId, name: "Theirs", fingerprint: "p3", provenance: "observed" });

    const mine = repo.listNodes({ projectId, kind: "page" });
    expect(mine).toHaveLength(2);
    expect(mine.every((node) => node.projectId === projectId)).toBe(true);
    expect(repo.countNodes({ projectId, kind: "page" })).toBe(2);

    const theirs = repo.listNodes({ projectId: otherProjectId, kind: "page" });
    expect(theirs).toHaveLength(1);
    expect(theirs[0]?.name).toBe("Theirs");
    expect(repo.countNodes({ projectId: otherProjectId })).toBe(1);

    // Without a projectId the listing stays unscoped (backward compatible).
    expect(repo.listNodes({ kind: "page" })).toHaveLength(3);
  });
});

describe("kb repository — edges", () => {
  it("connects nodes and is idempotent", () => {
    const page = repo.upsertNode({ kind: "page", projectId, fingerprint: "p", provenance: "observed" }).node;
    const state = repo.upsertNode({ kind: "state", projectId, fingerprint: "s", provenance: "observed" }).node;
    const first = repo.connectEdge({ projectId, fromId: page.id, toId: state.id, kind: "transitions_to", provenance: "observed" });
    const second = repo.connectEdge({ projectId, fromId: page.id, toId: state.id, kind: "transitions_to", provenance: "observed" });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.edge.id).toBe(first.edge.id);
    expect(repo.listEdges({ fromId: page.id })).toHaveLength(1);
  });

  it("supports contains / belongs_to / triggered_by relations", () => {
    const form = repo.upsertNode({ kind: "form", projectId, fingerprint: "f", provenance: "observed" }).node;
    const field = repo.upsertNode({ kind: "element", projectId, provenance: "observed" }).node;
    repo.connectEdge({ projectId, fromId: form.id, toId: field.id, kind: "contains", provenance: "observed" });
    const { edges } = repo.neighbors(form.id, { direction: "out", kind: "contains" });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.toId).toBe(field.id);
  });

  it("lists neighbors in both directions with node map", () => {
    const a = repo.upsertNode({ kind: "page", projectId, fingerprint: "a", provenance: "observed" }).node;
    const b = repo.upsertNode({ kind: "state", projectId, fingerprint: "b", provenance: "observed" }).node;
    repo.connectEdge({ projectId, fromId: a.id, toId: b.id, kind: "transitions_to", provenance: "observed" });
    const both = repo.neighbors(a.id, { direction: "both" });
    expect(both.edges).toHaveLength(1);
    expect(both.nodes.get(a.id)?.id).toBe(a.id);
    expect(both.nodes.get(b.id)?.id).toBe(b.id);
    const inbound = repo.neighbors(b.id, { direction: "in" });
    expect(inbound.edges).toHaveLength(1);
    const outbound = repo.neighbors(b.id, { direction: "out" });
    expect(outbound.edges).toHaveLength(0);
  });

  it("deleting a node cascades its edges", () => {
    const a = repo.upsertNode({ kind: "page", projectId, fingerprint: "a", provenance: "observed" }).node;
    const b = repo.upsertNode({ kind: "page", projectId, fingerprint: "b", provenance: "observed" }).node;
    repo.connectEdge({ projectId, fromId: a.id, toId: b.id, kind: "transitions_to", provenance: "observed" });
    expect(repo.deleteNode(a.id)).toBe(true);
    expect(repo.listEdges()).toHaveLength(0);
    expect(repo.getNode(b.id)).toBeDefined();
  });

  it("deletes a whole project graph", () => {
    repo.upsertNode({ kind: "page", projectId, fingerprint: "a", provenance: "observed" });
    repo.upsertNode({ kind: "page", projectId: otherProjectId, fingerprint: "a", provenance: "observed" });
    expect(repo.deleteProjectGraph(projectId)).toBe(1);
    expect(repo.countNodes()).toBe(1);
  });
});
