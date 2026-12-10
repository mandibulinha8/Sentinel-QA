import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { BudgetExceededError, ValidationError } from "@sentinelqa/core";
import { closeDatabase, createJobsRepository, migrate, openDatabase, type JobRecord, type JobsRepository } from "@sentinelqa/db";
import { JobCancelledError, JobManager, JobStateError, type JobContext } from "./manager.js";

/**
 * Job manager tests run real handlers against real SQLite state: the
 * orchestration logic under test is ours; nothing is mocked.
 */

interface Harness {
  db: DatabaseSync;
  jobs: JobsRepository;
  manager: JobManager;
}

const managers: JobManager[] = [];
const dbs: DatabaseSync[] = [];

function setup(options: ConstructorParameters<typeof JobManager>[0] = {}): Harness {
  const db = openDatabase(":memory:");
  migrate(db);
  const jobs = createJobsRepository(db);
  const manager = new JobManager({
    jobs,
    checkpointPollMs: 5,
    heartbeatMs: 30,
    stopTimeoutMs: 200,
    ...options,
  });
  dbs.push(db);
  managers.push(manager);
  return { db, jobs, manager };
}

afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.stop();
  for (const db of dbs.splice(0)) closeDatabase(db);
});

async function waitFor(
  manager: JobManager,
  jobId: string,
  predicate: (record: JobRecord) => boolean,
  timeoutMs = 3000,
): Promise<JobRecord> {
  const started = Date.now();
  for (;;) {
    const record = manager.get(jobId);
    if (record !== undefined && predicate(record)) return record;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Timed out waiting for job ${jobId} (status=${record?.status})`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("JobManager — happy path", () => {
  it("runs a handler to completion with progress and events", async () => {
    const { manager } = setup();
    const seen: number[] = [];
    manager.registerHandler("build", async (ctx: JobContext) => {
      for (let step = 0; step < 3; step++) {
        ctx.useActions();
        ctx.report({ step });
        seen.push(step);
        await ctx.checkpoint();
      }
    });
    await manager.start();

    const job = manager.submit({ kind: "build", params: { target: "prod" } });
    expect(job.status).toBe("queued");
    expect(job.correlationId).toMatch(/^cor_/);

    const finished = await waitFor(manager, job.id, (record) => record.status === "finished");
    expect(finished.startedAt).toBeTruthy();
    expect(finished.finishedAt).toBeTruthy();
    expect(seen).toEqual([0, 1, 2]);

    const events = manager.events(job.id);
    const transitions = events.filter((event) => event.type === "status_changed").map((event) => (event.payload as { to: string }).to);
    expect(transitions).toEqual(["queued", "running", "finished"]);
    expect(events.filter((event) => event.type === "progress")).toHaveLength(3);
    expect(manager.queuedCount).toBe(0);
  });

  it("fails cleanly with the sanitized handler error", async () => {
    const { manager } = setup();
    manager.registerHandler("build", async () => {
      throw new Error("handler exploded with sk-aaaaaaaaaaaaaaaaaaaaaaaa inside");
    });
    await manager.start();
    const job = manager.submit({ kind: "build" });

    const failed = await waitFor(manager, job.id, (record) => record.status === "failed");
    expect(failed.error).toContain("handler exploded");
    expect(failed.error).not.toContain("sk-aaaaaaaaaaaaaaaaaaaaaaaa");
  });

  it("rejects unknown kinds and submissions before start", async () => {
    const { manager } = setup();
    manager.registerHandler("build", async () => {});
    expect(() => manager.submit({ kind: "build" })).toThrow(ValidationError); // not started
    await manager.start();
    expect(() => manager.submit({ kind: "explore" })).toThrow(/No handler registered/);
  });
});

describe("JobManager — pause and resume", () => {
  it("pauses a running job at checkpoints and resumes it", async () => {
    const { manager } = setup();
    const gate = deferred();
    let steps = 0;
    manager.registerHandler("explore", async (ctx: JobContext) => {
      await gate.promise; // let the test pause us mid-run
      for (let step = 0; step < 6; step++) {
        await ctx.checkpoint();
        steps += 1;
        ctx.report({ step });
        await sleep(10);
      }
    });
    await manager.start();
    const job = manager.submit({ kind: "explore" });
    await waitFor(manager, job.id, (record) => record.status === "running");
    gate.resolve();
    await sleep(20); // let it progress a bit
    manager.pause(job.id);
    const paused = await waitFor(manager, job.id, (record) => record.status === "paused");
    expect(paused.startedAt).toBeTruthy();

    const stepsAtPause = steps;
    await sleep(40);
    expect(steps).toBe(stepsAtPause); // frozen while paused

    manager.resume(job.id);
    await waitFor(manager, job.id, (record) => record.status === "running");
    const finished = await waitFor(manager, job.id, (record) => record.status === "finished");
    expect(finished.status).toBe("finished");
    expect(steps).toBe(6);
  });

  it("pauses a queued job before it starts and resumes into execution", async () => {
    const { manager } = setup({ maxConcurrentJobs: 1 });
    const gate = deferred();
    manager.registerHandler("explore", async (ctx) => {
      await gate.promise;
      ctx.report({ done: true });
    });
    await manager.start();
    const blocker = manager.submit({ kind: "explore" });
    await waitFor(manager, blocker.id, (record) => record.status === "running");
    const queued = manager.submit({ kind: "explore" });
    manager.pause(queued.id);
    expect(manager.get(queued.id)?.status).toBe("paused");
    expect(manager.queuedCount).toBe(0);

    gate.resolve();
    await waitFor(manager, blocker.id, (record) => record.status === "finished");
    // The paused job must NOT have run yet.
    expect(manager.get(queued.id)?.status).toBe("paused");

    manager.resume(queued.id);
    const finished = await waitFor(manager, queued.id, (record) => record.status === "finished");
    expect(finished.status).toBe("finished");
  });
});

describe("JobManager — cancellation", () => {
  it("cancels a running job cooperatively at its next checkpoint", async () => {
    const { manager } = setup();
    const started = deferred();
    let checkpointsAfterCancel = 0;
    manager.registerHandler("explore", async (ctx) => {
      started.resolve();
      for (let step = 0; step < 1000; step++) {
        await ctx.checkpoint();
        checkpointsAfterCancel += 1;
        await sleep(5);
      }
    });
    await manager.start();
    const job = manager.submit({ kind: "explore" });
    await started.promise;
    await sleep(10);

    const cancelling = manager.cancel(job.id);
    expect(cancelling.status).toBe("cancelling");
    const cancelled = await waitFor(manager, job.id, (record) => record.status === "cancelled");
    expect(cancelled.finishedAt).toBeTruthy();
    expect(cancelled.error).toBeNull();
    // The handler stopped at the checkpoint right after cancellation.
    expect(checkpointsAfterCancel).toBeLessThan(50);
  });

  it("cancels a queued job without running it", async () => {
    const { manager } = setup({ maxConcurrentJobs: 1 });
    const gate = deferred();
    let runs = 0;
    manager.registerHandler("explore", async () => {
      runs += 1;
      await gate.promise;
    });
    await manager.start();
    const blocker = manager.submit({ kind: "explore" });
    await waitFor(manager, blocker.id, (record) => record.status === "running");
    const queued = manager.submit({ kind: "explore" });

    manager.cancel(queued.id);
    expect(manager.get(queued.id)?.status).toBe("cancelled");
    gate.resolve();
    await waitFor(manager, blocker.id, (record) => record.status === "finished");
    await sleep(20);
    expect(runs).toBe(1); // the cancelled job never executed
  });

  it("cancel on a terminal job is idempotent; invalid transitions throw", async () => {
    const { manager } = setup();
    manager.registerHandler("build", async () => {});
    await manager.start();
    const job = manager.submit({ kind: "build" });
    await waitFor(manager, job.id, (record) => record.status === "finished");

    expect(manager.cancel(job.id).status).toBe("finished");
    expect(() => manager.pause(job.id)).toThrow(JobStateError);
    expect(() => manager.resume(job.id)).toThrow(JobStateError);
  });

  it("exposes JobCancelledError semantics through the handler contract", async () => {
    const { manager } = setup();
    let caught: unknown;
    manager.registerHandler("explore", async (ctx) => {
      try {
        for (;;) {
          await ctx.checkpoint();
          await sleep(1); // yield to the event loop so cancel can arrive
        }
      } catch (error) {
        caught = error;
        throw error;
      }
    });
    await manager.start();
    const job = manager.submit({ kind: "explore" });
    await sleep(20);
    manager.cancel(job.id);
    await waitFor(manager, job.id, (record) => record.status === "cancelled");
    expect(caught).toBeInstanceOf(JobCancelledError);
  });
});

describe("JobManager — budgets", () => {
  it("fails the job when the action budget is exhausted", async () => {
    const { manager } = setup();
    manager.registerHandler("explore", async (ctx) => {
      ctx.useActions(250); // default maxActions = 200
    });
    await manager.start();
    const job = manager.submit({ kind: "explore" });
    const failed = await waitFor(manager, job.id, (record) => record.status === "failed");
    expect(failed.error).toContain("maxActions");
    expect(manager.events(job.id).some((event) => event.type === "budget_exceeded")).toBe(true);
  });

  it("honors per-job budget overrides and token accounting", async () => {
    const { manager } = setup();
    manager.registerHandler("explore", async (ctx) => {
      expect(ctx.budget.maxTokens).toBe(10);
      ctx.useTokens(11);
    });
    await manager.start();
    const job = manager.submit({ kind: "explore", budget: { maxTokens: 10 } });
    const failed = await waitFor(manager, job.id, (record) => record.status === "failed");
    expect(failed.error).toContain("maxTokens");
  });

  it("BudgetExceededError is a typed core error", () => {
    expect(new BudgetExceededError("x")).toBeInstanceOf(Error);
  });
});

describe("JobManager — concurrency and recovery", () => {
  it("never runs more jobs than maxConcurrentJobs", async () => {
    const { manager } = setup({ maxConcurrentJobs: 2 });
    let current = 0;
    let max = 0;
    manager.registerHandler("explore", async (ctx) => {
      current += 1;
      max = Math.max(max, current);
      await ctx.checkpoint();
      await sleep(20);
      current -= 1;
    });
    await manager.start();
    const ids = Array.from({ length: 5 }, () => manager.submit({ kind: "explore" }).id);
    for (const id of ids) await waitFor(manager, id, (record) => record.status === "finished");
    expect(max).toBeLessThanOrEqual(2);
    expect(max).toBeGreaterThan(1); // actually exercised concurrency
  });

  it("marks orphaned running jobs as failed after a restart, keeps queued ones", async () => {
    const db = openDatabase(":memory:");
    migrate(db);
    dbs.push(db);
    const jobs = createJobsRepository(db);

    // Simulate a previous process that died mid-flight.
    const orphan = jobs.create({ kind: "explore", params: { page: 1 } });
    jobs.update(orphan.id, { status: "running" });
    const cancelledBefore = jobs.create({ kind: "explore" });
    jobs.update(cancelledBefore.id, { status: "cancelled" });
    const queuedBefore = jobs.create({ kind: "explore" });
    jobs.update(queuedBefore.id, { status: "queued" }); // stays queued

    // New process.
    const manager = new JobManager({ jobs, checkpointPollMs: 5, stopTimeoutMs: 100 });
    managers.push(manager);
    let ran = false;
    manager.registerHandler("explore", async (ctx) => {
      ran = true;
      ctx.report({ resumed: true });
    });
    const recovered = manager.recoverOrphans();
    expect(recovered).toBe(1);
    expect(jobs.get(orphan.id)?.status).toBe("failed");
    expect(jobs.get(orphan.id)?.error).toContain("Orphaned");
    expect(jobs.get(cancelledBefore.id)?.status).toBe("cancelled"); // untouched
    expect(jobs.get(queuedBefore.id)?.status).toBe("queued"); // untouched

    await manager.start(); // start() recovers again (no-op) and drains the queue
    await waitFor(manager, queuedBefore.id, (record) => record.status === "finished");
    expect(ran).toBe(true);
  });

  it("notifies subscribers with live events", async () => {
    const { manager } = setup();
    const received: string[] = [];
    const unsubscribe = manager.subscribe((event) => received.push(event.type));
    manager.registerHandler("build", async (ctx) => {
      ctx.report({ step: 1 });
      await ctx.checkpoint();
    });
    await manager.start();
    const job = manager.submit({ kind: "build" });
    await waitFor(manager, job.id, (record) => record.status === "finished");

    expect(received).toContain("status_changed");
    expect(received).toContain("progress");
    unsubscribe();
    const countAfterUnsubscribe = received.length;
    manager.registerHandler("compile", async () => {});
    manager.submit({ kind: "compile" });
    await sleep(30);
    expect(received.length).toBe(countAfterUnsubscribe); // no events after unsubscribe
  });
});