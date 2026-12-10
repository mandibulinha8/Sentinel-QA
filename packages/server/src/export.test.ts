import { afterEach, describe, expect, it } from "vitest";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import { parseConfig } from "@sentinelqa/config";
import {
  closeDatabase,
  createAiCallsRepository,
  createElementsRepository,
  createJobsRepository,
  createProjectsRepository,
  createTestsRepository,
  migrate,
  openDatabase,
} from "@sentinelqa/db";
import type { FastifyInstance } from "fastify";
import { createApp, type ServerDeps } from "./index.js";

/**
 * Project export route tests (phase 10, instructions §11): tests export as
 * native Playwright source + IR + elements + flows; a test with unresolved
 * elements still exports its IR (source null + codegenError).
 */

const logger: SentinelLogger = createLogger({ name: "export-test", level: "silent" });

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
  const project = projects.create({ name: "Export App" });
  const tests = createTestsRepository(db);
  const elements = createElementsRepository(db, {
    enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
    ambiguityPolicy: "flag",
    forbidFragile: true,
  });
  const deps: ServerDeps = {
    config: parsed.config,
    projects,
    jobs: createJobsRepository(db),
    aiCalls: createAiCallsRepository(db),
    jobManager: undefined,
    tests,
    elements,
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

function testIr(id: string, steps: unknown[]): Record<string, unknown> {
  return {
    schemaVersion: "1",
    id,
    name: id,
    suite: "auth",
    requirements: [],
    priority: "high",
    tags: [],
    oracleMode: "requirement",
    variables: {},
    data: {},
    setup: [],
    steps,
    teardown: [],
    metadata: { generatedBy: "manual" },
  };
}

describe("project export", () => {
  it("exports tests as Playwright source + IR + elements", async () => {
    const h = await setup();
    const tests = createTestsRepository(h.db);
    const elements = createElementsRepository(h.db, {
      enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
      ambiguityPolicy: "flag",
      forbidFragile: true,
    });
    elements.create({
      projectId: h.projectId,
      logicalId: "login.submit",
      description: "Sign in",
      role: "button",
      accessibleName: "Sign in",
      candidates: [{ candidate: { strategy: "testid", value: "login.submit" }, meta: { rank: 0, source: "recorder" } }],
    });
    tests.createTest({
      projectId: h.projectId,
      id: "T-1",
      suite: "auth",
      name: "T-1",
      ir: testIr("T-1", [
        { kind: "navigate", target: "/login" },
        { kind: "click", element: "login.submit" },
      ]),
      status: "approved",
    });

    const res = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/export` });
    expect(res.statusCode).toBe(200);
    const bundle = res.json() as {
      project: { name: string };
      readme: string;
      tests: Array<{ id: string; source: string | null; codegenError: string | null; ir: unknown }>;
      elements: Array<{ logicalId: string }>;
    };
    expect(bundle.project.name).toBe("Export App");
    expect(bundle.readme).toContain("npx playwright test");
    expect(bundle.tests).toHaveLength(1);
    expect(bundle.tests[0]!.source).toContain("@playwright/test");
    expect(bundle.tests[0]!.codegenError).toBeNull();
    expect(bundle.elements.some((element) => element.logicalId === "login.submit")).toBe(true);
  });

  it("exports the IR (source null) when an element cannot be resolved", async () => {
    const h = await setup();
    const tests = createTestsRepository(h.db);
    // No element registered → login.submit is unresolved.
    tests.createTest({
      projectId: h.projectId,
      id: "T-2",
      suite: "auth",
      name: "T-2",
      ir: testIr("T-2", [{ kind: "click", element: "login.submit" }]),
      status: "draft",
    });

    const res = await h.app.inject({ method: "GET", url: `/api/projects/${h.projectId}/export` });
    const bundle = res.json() as { tests: Array<{ id: string; source: string | null; codegenError: string | null; ir: unknown }> };
    expect(bundle.tests).toHaveLength(1);
    expect(bundle.tests[0]!.source).toBeNull();
    expect(bundle.tests[0]!.codegenError).toContain("login.submit");
    expect(bundle.tests[0]!.ir).toBeDefined(); // IR still exported
  });
});
