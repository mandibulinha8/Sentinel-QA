import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import {
  createAiCallsRepository,
  createProjectsRepository,
  createTestRunsRepository,
  migrate,
  openDatabase,
} from "./index.js";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

describe("test runs repository", () => {
  it("lifecycle: running -> finished with results round-trip", () => {
    const db = freshDb();
    const runs = createTestRunsRepository(db);

    const run = runs.startRun({ projectId: null, projectDir: "/tmp/proj", suiteFilter: "auth" });
    expect(run.id).toMatch(/^run_[0-9a-z]{24}$/);
    expect(run.status).toBe("running");
    expect(run.finishedAt).toBeNull();

    runs.addResult({
      runId: run.id,
      testId: "AUTH-001",
      specFile: "auth/AUTH-001.spec.ts",
      title: "Admin can sign in",
      projectName: "chromium",
      status: "passed",
      durationMs: 1200,
      attempts: 1,
      artifacts: [{ name: "screenshot", contentType: "image/png", path: "artifacts/shot.png" }],
    });
    runs.addResult({
      runId: run.id,
      testId: "AUTH-002",
      title: "Invalid password shows error",
      status: "failed",
      durationMs: 900,
      error: "expect(received).toContainText(expected)",
    });

    const finished = runs.finishRun(run.id, { status: "finished", stats: { expected: 1, unexpected: 1 } });
    expect(finished?.status).toBe("finished");
    expect(finished?.finishedAt).toBeTruthy();
    expect(finished?.stats).toEqual({ expected: 1, unexpected: 1 });

    const results = runs.listResults(run.id);
    expect(results).toHaveLength(2);
    expect(results[0]!.testId).toBe("AUTH-001");
    expect(results[0]!.artifacts).toEqual([{ name: "screenshot", contentType: "image/png", path: "artifacts/shot.png" }]);
    expect(results[1]!.error).toContain("toContainText");
    expect(results[1]!.attempts).toBe(1);
  });

  it("rejects results for unknown runs and invalid statuses", () => {
    const db = freshDb();
    const runs = createTestRunsRepository(db);
    expect(() => runs.addResult({ runId: "run_missing", title: "x", status: "passed" })).toThrow(ValidationError);
    const run = runs.startRun();
    expect(() => runs.addResult({ runId: run.id, title: "x", status: "exploded" as never })).toThrow(ValidationError);
    expect(runs.finishRun("run_missing", { status: "finished" })).toBeUndefined();
  });

  it("lists runs with filters", () => {
    const db = freshDb();
    const runs = createTestRunsRepository(db);
    const projects = createProjectsRepository(db);
    const projectA = projects.create({ name: "App A" });
    const projectB = projects.create({ name: "App B" });
    const a = runs.startRun({ projectId: projectA.id });
    runs.startRun({ projectId: projectB.id });
    runs.finishRun(a.id, { status: "failed" });

    expect(runs.listRuns({ projectId: projectA.id })).toHaveLength(1);
    expect(runs.listRuns({ status: "failed" })[0]!.id).toBe(a.id);
    expect(runs.listRuns()).toHaveLength(2);
  });
});

describe("ai calls repository", () => {
  it("records calls and round-trips metrics", () => {
    const db = freshDb();
    const calls = createAiCallsRepository(db);

    const record = calls.record({
      correlationId: "cor_x",
      jobId: "job_x",
      task: "design.test-cases",
      role: "reasoning",
      providerId: "local",
      modelId: "gpt-test",
      mode: "structured",
      status: "ok",
      attempts: 2,
      promptTokens: 1500,
      completionTokens: 800,
      latencyMs: 2300,
      startedAt: "2026-12-10T10:00:00.000Z",
      finishedAt: "2026-12-10T10:00:02.300Z",
      metadata: { strategy: "json_schema" },
    });

    expect(record.id).toMatch(/^ai_[0-9a-z]{24}$/);
    const stored = calls.get(record.id);
    expect(stored).toEqual(record);
    expect(stored?.metadata).toEqual({ strategy: "json_schema" });
  });

  it("summarizes activity for the AI Activity UI", () => {
    const db = freshDb();
    const calls = createAiCallsRepository(db);
    const base = { providerId: "local", modelId: "m1", mode: "text" as const, startedAt: "2026-12-10T10:00:00.000Z" };
    calls.record({ ...base, task: "t1", status: "ok", promptTokens: 100, completionTokens: 50, latencyMs: 1000 });
    calls.record({ ...base, task: "t1", status: "error", promptTokens: 100, latencyMs: 3000, error: "boom" });
    calls.record({ ...base, task: "t2", modelId: "m2", status: "cancelled" });

    const summary = calls.summarize();
    expect(summary.totalCalls).toBe(3);
    expect(summary.okCalls).toBe(1);
    expect(summary.errorCalls).toBe(1);
    expect(summary.cancelledCalls).toBe(1);
    expect(summary.promptTokens).toBe(200);
    expect(summary.completionTokens).toBe(50);
    expect(summary.averageLatencyMs).toBe(2000);
    expect(summary.byTask.find((entry) => entry.task === "t1")?.calls).toBe(2);
    expect(summary.byModel).toHaveLength(2);
  });

  it("filters by correlation, job, task and status", () => {
    const db = freshDb();
    const calls = createAiCallsRepository(db);
    const base = { providerId: "p", modelId: "m", mode: "text" as const, startedAt: "2026-12-10T10:00:00.000Z", task: "t" };
    calls.record({ ...base, status: "ok", correlationId: "cor_a", jobId: "job_a" });
    calls.record({ ...base, status: "error", correlationId: "cor_b", jobId: "job_b" });

    expect(calls.list({ correlationId: "cor_a" })[0]!.status).toBe("ok");
    expect(calls.list({ jobId: "job_b" })[0]!.status).toBe("error");
    expect(calls.list({ status: "ok" })).toHaveLength(1);
    expect(calls.list({ task: "t" })).toHaveLength(2);
    expect(() => calls.list({ status: "nope" as never })).toThrow(ValidationError);
  });
});