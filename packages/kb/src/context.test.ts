import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { closeDatabase, createProjectsRepository, migrate, openDatabase } from "@sentinelqa/db";
import { buildContext } from "./context.js";
import { createKbRepository, type KbRepository } from "./repository.js";
import type { KbNode } from "./types.js";

/** Selective context retrieval (§4/§18): bounded task-oriented subgraphs. */

let db: DatabaseSync;
let repo: KbRepository;
let projectId: string;

function node(repo: KbRepository, kind: KbNode["kind"], name: string, fingerprint?: string): KbNode {
  return repo.upsertNode({ kind, projectId, name, fingerprint, provenance: "observed" }).node;
}

function link(repo: KbRepository, from: KbNode, to: KbNode, kind = "contains"): void {
  repo.connectEdge({ projectId, fromId: from.id, toId: to.id, kind, provenance: "observed" });
}

beforeEach(() => {
  db = openDatabase();
  migrate(db);
  projectId = createProjectsRepository(db).create({ name: "P", description: "" }).id;
  repo = createKbRepository(db);
});

afterEach(() => {
  closeDatabase(db);
});

describe("buildContext", () => {
  it("walks the graph from page seeds with BFS", () => {
    const page = node(repo, "page", "Customers", "p1");
    const state = node(repo, "state", "List state", "s1");
    const form = node(repo, "form", "Search form", "f1");
    const element = node(repo, "element", "Search box");
    link(repo, page, state, "transitions_to");
    link(repo, state, form);
    link(repo, form, element);

    const context = buildContext(repo, "explore", { maxDepth: 3 });
    const ids = new Set(context.nodes.map((n) => n.id));
    expect(ids.has(page.id)).toBe(true);
    expect(ids.has(state.id)).toBe(true);
    expect(ids.has(form.id)).toBe(true);
    expect(ids.has(element.id)).toBe(true);
    expect(context.truncated).toBe(false);
    expect(context.estimatedTokens).toBeGreaterThan(0);
  });

  it("respects maxDepth", () => {
    const page = node(repo, "page", "P", "p");
    const state = node(repo, "state", "S", "s");
    const deep = node(repo, "form", "D", "d");
    link(repo, page, state, "transitions_to");
    link(repo, state, deep);

    const shallow = buildContext(repo, "explore", { maxDepth: 0 });
    expect(shallow.nodes.map((n) => n.id)).toEqual([page.id]);

    const medium = buildContext(repo, "explore", { maxDepth: 1 });
    const ids = new Set(medium.nodes.map((n) => n.id));
    expect(ids.has(state.id)).toBe(true);
    expect(ids.has(deep.id)).toBe(false);
  });

  it("truncates at maxNodes and reports it", () => {
    const page = node(repo, "page", "P", "p");
    for (let i = 0; i < 10; i++) {
      const child = node(repo, "state", `S${i}`, `s${i}`);
      link(repo, page, child, "transitions_to");
    }
    const context = buildContext(repo, "explore", { maxNodes: 4, maxDepth: 2 });
    expect(context.nodes).toHaveLength(4);
    expect(context.truncated).toBe(true);
  });

  it("filters by task-specific kinds (design never returns raw elements)", () => {
    const page = node(repo, "page", "P", "p");
    const rule = node(repo, "rule", "R", "r");
    const element = node(repo, "element", "E");
    link(repo, page, rule, "documents");
    link(repo, page, element);

    const design = buildContext(repo, "design", { maxDepth: 2 });
    const kinds = new Set(design.nodes.map((n) => n.kind));
    expect(kinds.has("page")).toBe(true);
    expect(kinds.has("rule")).toBe(true);
    expect(kinds.has("element")).toBe(false);
  });

  it("honors explicit seeds", () => {
    const unrelated = node(repo, "page", "Unrelated", "u");
    const seed = node(repo, "page", "Seed", "s");
    const child = node(repo, "state", "Child", "c");
    link(repo, seed, child, "transitions_to");
    link(repo, unrelated, child, "transitions_to");

    const context = buildContext(repo, "explore", { seedNodeIds: [seed.id], maxDepth: 1 });
    const ids = new Set(context.nodes.map((n) => n.id));
    expect(ids.has(seed.id)).toBe(true);
    expect(ids.has(child.id)).toBe(true);
    expect(ids.has(unrelated.id)).toBe(false);
  });

  it("falls back to root nodes when there are no pages", () => {
    const root = node(repo, "application", "App");
    const module = node(repo, "module", "M");
    link(repo, root, module);
    const context = buildContext(repo, "explore", { maxDepth: 1 });
    const ids = new Set(context.nodes.map((n) => n.id));
    expect(ids.has(root.id)).toBe(true);
    expect(ids.has(module.id)).toBe(true);
  });

  it("drops nodes until the token budget fits", () => {
    const page = node(repo, "page", "P", "p");
    for (let i = 0; i < 30; i++) {
      const child = node(repo, "state", `State number ${i} with a fairly long descriptive name`, `s${i}`);
      link(repo, page, child, "transitions_to");
    }
    const context = buildContext(repo, "explore", { maxNodes: 40, maxDepth: 1, maxTokens: 300 });
    expect(context.estimatedTokens).toBeLessThanOrEqual(300);
    expect(context.truncated).toBe(true);
    // The seed always survives.
    expect(context.nodes.some((n) => n.id === page.id)).toBe(true);
  });

  it("returns an empty (but valid) context for an empty graph", () => {
    const context = buildContext(repo, "design");
    expect(context.nodes).toEqual([]);
    expect(context.edges).toEqual([]);
    expect(context.estimatedTokens).toBe(0);
    expect(context.truncated).toBe(false);
  });

  it("scopes retrieval to one project when projectId is given", () => {
    const otherProjectId = createProjectsRepository(db).create({ name: "Other", description: "" }).id;
    const myPage = repo.upsertNode({ kind: "page", projectId, name: "My page", fingerprint: "p-mine", provenance: "observed" }).node;
    const myState = repo.upsertNode({ kind: "state", projectId, name: "My state", fingerprint: "s-mine", provenance: "observed" }).node;
    repo.connectEdge({ projectId, fromId: myPage.id, toId: myState.id, kind: "transitions_to", provenance: "observed" });
    const theirPage = repo
      .upsertNode({ kind: "page", projectId: otherProjectId, name: "Their page", fingerprint: "p-theirs", provenance: "observed" })
      .node;

    const scoped = buildContext(repo, "explore", { projectId, maxDepth: 2 });
    const ids = new Set(scoped.nodes.map((n) => n.id));
    expect(ids.has(myPage.id)).toBe(true);
    expect(ids.has(myState.id)).toBe(true);
    expect(ids.has(theirPage.id)).toBe(false);

    // Without the scope, both projects' pages seed the context (unscoped).
    const unscoped = buildContext(repo, "explore", { maxDepth: 0 });
    const allIds = new Set(unscoped.nodes.map((n) => n.id));
    expect(allIds.has(myPage.id)).toBe(true);
    expect(allIds.has(theirPage.id)).toBe(true);
  });
});
