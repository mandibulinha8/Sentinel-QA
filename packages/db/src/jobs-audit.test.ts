import { describe, expect, it } from "vitest";
import { ValidationError } from "@sentinelqa/core";
import {
  createAuditRepository,
  createJobsRepository,
  migrate,
  openDatabase,
} from "./index.js";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

describe("jobs repository", () => {
  it("creates jobs as queued with JSON params round-trip", () => {
    const db = freshDb();
    const jobs = createJobsRepository(db);

    const job = jobs.create({
      kind: "explore",
      projectId: "prj_x",
      correlationId: "cor_y",
      params: { url: "http://localhost:8570", maxActions: 50 },
      budget: { maxTokens: 10_000 },
    });

    expect(job.id).toMatch(/^job_[0-9a-z]{24}$/);
    expect(job.status).toBe("queued");
    expect(job.kind).toBe("explore");
    expect(job.params).toEqual({ url: "http://localhost:8570", maxActions: 50 });
    expect(job.budget).toEqual({ maxTokens: 10_000 });
    expect(job.startedAt).toBeNull();
    expect(job.finishedAt).toBeNull();
    expect(jobs.get(job.id)).toEqual(job);
  });

  it("rejects invalid kinds and statuses", () => {
    const db = freshDb();
    const jobs = createJobsRepository(db);
    expect(() => jobs.create({ kind: "deploy" as never })).toThrow(ValidationError);
    const job = jobs.create({ kind: "build" });
    expect(() => jobs.update(job.id, { status: "exploding" as never })).toThrow(ValidationError);
  });

  it("tracks started/finished timestamps through the lifecycle", () => {
    const db = freshDb();
    const jobs = createJobsRepository(db);
    const job = jobs.create({ kind: "design" });

    const running = jobs.update(job.id, { status: "running" });
    expect(running?.status).toBe("running");
    expect(running?.startedAt).toBeTruthy();

    const paused = jobs.update(job.id, { status: "paused", progress: { step: 3 } });
    expect(paused?.status).toBe("paused");
    expect(paused?.startedAt).toBe(running?.startedAt);
    expect(paused?.finishedAt).toBeNull();
    expect(paused?.progress).toEqual({ step: 3 });

    const resumed = jobs.update(job.id, { status: "running" });
    expect(resumed?.startedAt).toBe(running?.startedAt);

    const finished = jobs.update(job.id, { status: "finished" });
    expect(finished?.status).toBe("finished");
    expect(finished?.finishedAt).toBeTruthy();

    // A failed job records its error and terminal timestamp.
    const failing = jobs.create({ kind: "build" });
    const failed = jobs.update(failing.id, { status: "failed", error: "provider timeout" });
    expect(failed?.error).toBe("provider timeout");
    expect(failed?.finishedAt).toBeTruthy();
  });

  it("appends ordered events and rejects events for unknown jobs", () => {
    const db = freshDb();
    const jobs = createJobsRepository(db);
    const job = jobs.create({ kind: "run-suite" });

    jobs.appendEvent(job.id, "started");
    jobs.appendEvent(job.id, "progress", { done: 2, total: 5 });
    jobs.appendEvent(job.id, "finished");

    const events = jobs.listEvents(job.id);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(events.map((e) => e.type)).toEqual(["started", "progress", "finished"]);
    expect(events[1]!.payload).toEqual({ done: 2, total: 5 });

    expect(() => jobs.appendEvent("job_nope", "x")).toThrow(ValidationError);
  });

  it("filters and paginates the job list", () => {
    const db = freshDb();
    const jobs = createJobsRepository(db);

    jobs.create({ kind: "explore", projectId: "prj_1" });
    const middle = jobs.create({ kind: "explore", projectId: "prj_2" });
    const b = jobs.create({ kind: "build", projectId: "prj_1" });
    jobs.update(b.id, { status: "running" });

    expect(jobs.list({ kind: "explore" })).toHaveLength(2);
    expect(jobs.list({ projectId: "prj_1" })).toHaveLength(2);
    expect(jobs.list({ status: "running" }).map((j) => j.id)).toEqual([b.id]);
    // Newest first:
    expect(jobs.list()[0]!.id).toBe(b.id);

    const page = jobs.list({ limit: 1, offset: 1 });
    expect(page).toHaveLength(1);
    expect(page[0]!.id).toBe(middle.id);
    expect(() => jobs.list({ status: "nope" as never })).toThrow(ValidationError);
  });
});

describe("audit repository", () => {
  it("appends entries and lists with filters (newest first)", () => {
    const db = freshDb();
    const audit = createAuditRepository(db);

    audit.append({ actor: "qa", action: "test-case.approved", entityType: "test-case", entityId: "tc_1", payload: { note: "ok" } });
    audit.append({ actor: "system", action: "job.finished", entityType: "job", entityId: "job_1", correlationId: "cor_1" });
    audit.append({ actor: "qa", action: "test-case.approved", entityType: "test-case", entityId: "tc_2" });

    const all = audit.list();
    expect(all).toHaveLength(3);
    expect(all[0]!.action).toBe("test-case.approved"); // newest first
    expect(all[0]!.entityId).toBe("tc_2");

    const forTestCase = audit.list({ entityType: "test-case" });
    expect(forTestCase).toHaveLength(2);

    const forEntity = audit.list({ entityId: "tc_1" });
    expect(forEntity).toHaveLength(1);
    expect(forEntity[0]!.payload).toEqual({ note: "ok" });
    expect(forEntity[0]!.actor).toBe("qa");

    const byCorrelation = audit.list({ correlationId: "cor_1" });
    expect(byCorrelation).toHaveLength(1);
    expect(byCorrelation[0]!.action).toBe("job.finished");

    expect(audit.list({ limit: 1 })).toHaveLength(1);
  });
});