import {
  BudgetExceededError,
  ValidationError,
  createLogger,
  newCorrelationId,
  sanitizeString,
  toErrorInfo,
  withCorrelation,
  type JobKind,
  type JobStatus,
  type SentinelLogger,
} from "@sentinelqa/core";
import type { JobEventRecord, JobRecord, JobsRepository, ListJobsFilter } from "@sentinelqa/db";
import { BudgetTracker, DEFAULT_JOB_BUDGETS, resolveBudget, type JobBudget, type JobBudgetInput } from "./budget.js";
import { JobCancelledError, JobStateError } from "./errors.js";

export { JobCancelledError, JobStateError } from "./errors.js";
export { resolveBudget, DEFAULT_JOB_BUDGETS, type JobBudget, type JobBudgetInput } from "./budget.js";

/**
 * In-process job manager (ADR-0008): memory queue + persistent state in
 * SQLite (jobs/job_events). Long-running AI/browser tasks are observable and
 * controllable: cooperative pause/resume/cancel at checkpoint boundaries,
 * heartbeats, budgets, event subscription (SSE upstream) and orphan recovery
 * after process restarts.
 */

export interface JobContext {
  readonly jobId: string;
  readonly kind: JobKind;
  readonly projectId: string | null;
  readonly correlationId: string;
  readonly params: unknown;
  readonly budget: JobBudget;
  /** Correlated child logger (sanitized automatically). */
  readonly log: SentinelLogger;
  /**
   * Control point: honors pause (waits) and cancellation (throws
   * JobCancelledError). Jobs must call this between actions, AI calls and
   * other long phases. Also checks the elapsed-time budget.
   */
  checkpoint(): Promise<void>;
  /** Persist progress (jobs.progress) and emit a progress event. */
  report(progress: unknown): void;
  /** Consume action budget; throws BudgetExceededError past the limit. */
  useActions(count?: number): void;
  /** Consume token budget; throws BudgetExceededError past the limit. */
  useTokens(count: number): void;
  readonly actions: number;
  readonly tokens: number;
  readonly elapsedMs: number;
}

export type JobHandler = (ctx: JobContext) => Promise<void>;

export interface SubmitJobInput {
  kind: JobKind;
  projectId?: string | null;
  correlationId?: string | null;
  params?: unknown;
  budget?: JobBudgetInput;
}

export interface JobManagerOptions {
  jobs: JobsRepository;
  /** Concurrent running jobs (default 2; mirrored from budgets.maxConcurrentJobs). */
  maxConcurrentJobs?: number;
  /** Heartbeat interval for running jobs (default 15000ms). */
  heartbeatMs?: number;
  /** Poll interval while paused at a checkpoint (default 250ms). */
  checkpointPollMs?: number;
  /** After this delay a cancelling job is force-finalized (default 10000ms). */
  cancelForceMs?: number;
  /** stop() wait for in-flight handlers (default 5000ms). */
  stopTimeoutMs?: number;
  /** Budget defaults (usually from config budgets). */
  budgets?: JobBudget;
  logger?: SentinelLogger;
  sleep?: (ms: number) => Promise<void>;
}

interface Control {
  paused: boolean;
  cancelRequested: boolean;
  forceTimer?: NodeJS.Timeout;
}

interface RunningJob {
  promise: Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const TERMINAL: readonly JobStatus[] = ["cancelled", "finished", "failed"];

export class JobManager {
  readonly #jobs: JobsRepository;
  readonly #handlers = new Map<JobKind, JobHandler>();
  readonly #queue: string[] = [];
  readonly #controls = new Map<string, Control>();
  readonly #running = new Map<string, RunningJob>();
  readonly #listeners = new Set<(event: JobEventRecord) => void>();
  readonly #maxConcurrent: number;
  readonly #heartbeatMs: number;
  readonly #checkpointPollMs: number;
  readonly #cancelForceMs: number;
  readonly #stopTimeoutMs: number;
  readonly #budgets: JobBudget;
  readonly #logger: SentinelLogger;
  readonly #sleep: (ms: number) => Promise<void>;

  #heartbeatTimer: NodeJS.Timeout | undefined;
  #pumpScheduled = false;
  #started = false;
  #stopping = false;

  constructor(options: JobManagerOptions) {
    this.#jobs = options.jobs;
    this.#maxConcurrent = Math.max(1, options.maxConcurrentJobs ?? 2);
    this.#heartbeatMs = options.heartbeatMs ?? 15_000;
    this.#checkpointPollMs = options.checkpointPollMs ?? 250;
    this.#cancelForceMs = options.cancelForceMs ?? 10_000;
    this.#stopTimeoutMs = options.stopTimeoutMs ?? 5_000;
    this.#budgets = options.budgets ?? DEFAULT_JOB_BUDGETS;
    this.#logger = options.logger ?? createLogger({ name: "@sentinelqa/runtime", level: "silent" });
    this.#sleep = options.sleep ?? defaultSleep;
  }

  // -- Handler registration -------------------------------------------------

  registerHandler(kind: JobKind, handler: JobHandler): void {
    if (this.#handlers.has(kind)) {
      throw new ValidationError(`A handler for job kind "${kind}" is already registered`);
    }
    this.#handlers.set(kind, handler);
  }

  // -- Lifecycle --------------------------------------------------------------

  /** Start the scheduler: recover orphans, adopt queued jobs, heartbeat, drain. */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    this.#stopping = false;
    this.recoverOrphans();
    this.#adoptQueuedJobs();
    this.#heartbeatTimer = setInterval(() => this.#heartbeat(), this.#heartbeatMs);
    this.#heartbeatTimer.unref?.();
    this.schedulePump();
  }

  /**
   * Stop accepting work and wait (bounded) for in-flight handlers. Jobs left
   * running keep their persisted state and are recovered on next start.
   */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#heartbeatTimer !== undefined) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = undefined;
    }
    const pending = [...this.#running.values()].map((entry) => entry.promise);
    if (pending.length > 0) {
      const timeout = new Promise<"timeout">((resolve) => {
        const timer = setTimeout(() => resolve("timeout"), this.#stopTimeoutMs);
        timer.unref?.();
      });
      await Promise.race([Promise.allSettled(pending), timeout]);
    }
  }

  get started(): boolean {
    return this.#started && !this.#stopping;
  }

  get runningCount(): number {
    return this.#running.size;
  }

  get queuedCount(): number {
    return this.#queue.length;
  }

  // -- Submission -------------------------------------------------------------

  submit(input: SubmitJobInput): JobRecord {
    if (this.#stopping || !this.#started) {
      throw new ValidationError("JobManager is not started (call start() first)");
    }
    const handler = this.#handlers.get(input.kind);
    if (handler === undefined) {
      throw new ValidationError(`No handler registered for job kind "${input.kind}"`);
    }
    const correlationId = input.correlationId ?? newCorrelationId();
    const budget = resolveBudget(input.budget, this.#budgets);
    const record = this.#jobs.create({
      kind: input.kind,
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      correlationId,
      ...(input.params !== undefined ? { params: input.params } : {}),
      budget,
    });
    this.addEvent(record.id, "status_changed", { to: "queued" });
    this.#queue.push(record.id);
    this.schedulePump();
    return record;
  }

  // -- Control (pause / resume / cancel) --------------------------------------

  pause(jobId: string): JobRecord {
    const record = this.#requireJob(jobId);
    if (TERMINAL.includes(record.status)) {
      throw new JobStateError(`Cannot pause a ${record.status} job (${jobId})`);
    }
    if (record.status === "paused") {
      throw new JobStateError(`Job ${jobId} is already paused`);
    }
    const control = this.#controls.get(jobId);
    if (control !== undefined) {
      control.paused = true;
    } else {
      // Queued job: remove from the queue so it never starts.
      const index = this.#queue.indexOf(jobId);
      if (index !== -1) this.#queue.splice(index, 1);
    }
    return this.#transition(jobId, "paused", record.status);
  }

  resume(jobId: string): JobRecord {
    const record = this.#requireJob(jobId);
    if (record.status !== "paused") {
      throw new JobStateError(`Cannot resume a ${record.status} job (${jobId}): not paused`);
    }
    const control = this.#controls.get(jobId);
    if (control !== undefined) {
      control.paused = false;
      return this.#transition(jobId, "running", record.status);
    }
    // Was queued-and-paused: back to the queue.
    this.#jobs.update(jobId, { status: "queued" });
    this.addEvent(jobId, "status_changed", { from: "paused", to: "queued" });
    this.#queue.push(jobId);
    this.schedulePump();
    return this.#requireJob(jobId);
  }

  cancel(jobId: string): JobRecord {
    const record = this.#requireJob(jobId);
    if (TERMINAL.includes(record.status)) {
      return record; // idempotent
    }
    const control = this.#controls.get(jobId);
    if (control === undefined) {
      // Not started yet: cancel directly.
      const index = this.#queue.indexOf(jobId);
      if (index !== -1) this.#queue.splice(index, 1);
      return this.#transition(jobId, "cancelled", record.status);
    }
    control.cancelRequested = true;
    this.#transition(jobId, "cancelling", record.status);
    // Bounded force-finalize: if the handler never reaches a checkpoint,
    // finalize anyway (the handler is then detached).
    control.forceTimer = setTimeout(() => {
      const current = this.#jobs.get(jobId);
      if (current !== undefined && current.status === "cancelling") {
        this.#logger.warn({ jobId }, "Cancelling job force-finalized after timeout");
        this.#finalize(jobId, "cancelled", undefined, "status_changed", "cancelling");
      }
    }, this.#cancelForceMs);
    control.forceTimer.unref?.();
    return this.#requireJob(jobId);
  }

  // -- Queries ------------------------------------------------------------------

  get(jobId: string): JobRecord | undefined {
    return this.#jobs.get(jobId);
  }

  list(filter?: ListJobsFilter): JobRecord[] {
    return this.#jobs.list(filter);
  }

  events(jobId: string, limit?: number): JobEventRecord[] {
    return this.#jobs.listEvents(jobId, limit);
  }

  /** Subscribe to live job events (used by the SSE endpoint). */
  subscribe(listener: (event: JobEventRecord) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  addEvent(jobId: string, type: string, payload?: unknown): JobEventRecord {
    const event = this.#jobs.appendEvent(jobId, type, payload);
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // A broken listener must never break the job pipeline.
      }
    }
    return event;
  }

  // -- Recovery -----------------------------------------------------------------

  /**
   * Mark orphaned jobs as failed after a process restart (ADR-0008: running
   * jobs are never re-executed automatically to avoid duplicate effects).
   * Paused jobs survive (they can be resumed with registered handlers);
   * queued jobs survive too (the new process drains them).
   */
  recoverOrphans(): number {
    let recovered = 0;
    for (const status of ["running", "cancelling"] as const) {
      for (const record of this.#jobs.list({ status, limit: 500 })) {
        this.#jobs.update(record.id, {
          status: "failed",
          error: "Orphaned by process restart: the job was interrupted and will not be re-executed automatically",
        });
        this.addEvent(record.id, "status_changed", { from: status, to: "failed", error: "orphaned by process restart" });
        recovered += 1;
      }
    }
    return recovered;
  }

  // -- Internals ------------------------------------------------------------------

  #requireJob(jobId: string): JobRecord {
    const record = this.#jobs.get(jobId);
    if (record === undefined) {
      throw new ValidationError(`Job ${jobId} does not exist`);
    }
    return record;
  }

  /**
   * After a restart, queued jobs persisted by a previous process are adopted
   * back into the in-memory queue — but only when this process has a handler
   * for their kind (otherwise they stay queued, untouched).
   */
  #adoptQueuedJobs(): void {
    const queued = this.#jobs.list({ status: "queued", limit: 500 });
    const known = new Set(this.#queue);
    for (const record of queued) {
      if (known.has(record.id)) continue;
      if (!this.#handlers.has(record.kind)) {
        this.#logger.debug(
          { jobId: record.id, kind: record.kind },
          "Queued job left untouched: no handler registered in this process",
        );
        continue;
      }
      this.#queue.push(record.id);
    }
  }

  #transition(jobId: string, to: JobStatus, from: JobStatus): JobRecord {
    const updated = this.#jobs.update(jobId, { status: to });
    this.addEvent(jobId, "status_changed", { from, to });
    if (updated === undefined) throw new ValidationError(`Job ${jobId} disappeared during transition`);
    return updated;
  }

  #finalize(jobId: string, status: JobStatus, error: string | undefined, eventType: string, from: JobStatus): void {
    const control = this.#controls.get(jobId);
    if (control?.forceTimer !== undefined) {
      clearTimeout(control.forceTimer);
      control.forceTimer = undefined;
    }
    this.#jobs.update(jobId, { status, ...(error !== undefined ? { error } : {}) });
    this.addEvent(jobId, eventType, { from, to: status, ...(error !== undefined ? { error } : {}) });
  }

  schedulePump(): void {
    if (this.#pumpScheduled || this.#stopping) return;
    this.#pumpScheduled = true;
    const timer = setTimeout(() => {
      this.#pumpScheduled = false;
      this.#pump();
    }, 0);
    timer.unref?.();
  }

  #pump(): void {
    if (this.#stopping) return;
    while (this.#running.size < this.#maxConcurrent && this.#queue.length > 0) {
      const jobId = this.#queue.shift()!;
      const record = this.#jobs.get(jobId);
      if (record === undefined || record.status !== "queued") continue; // cancelled/paused meanwhile
      this.#startJob(record);
    }
  }

  #startJob(record: JobRecord): void {
    const handler = this.#handlers.get(record.kind);
    if (handler === undefined) {
      // Handler removed after submit: fail cleanly.
      this.#jobs.update(record.id, { status: "failed", error: `No handler registered for kind "${record.kind}"` });
      this.addEvent(record.id, "status_changed", { from: "queued", to: "failed", error: "no handler registered" });
      return;
    }

    const control: Control = { paused: false, cancelRequested: false };
    this.#controls.set(record.id, control);
    this.#transition(record.id, "running", "queued");

    const correlationId = record.correlationId ?? newCorrelationId();
    const budget = (record.budget as JobBudget | null) ?? this.#budgets;
    const tracker = new BudgetTracker(budget, Date.now(), correlationId);
    const checkpoint = async (): Promise<void> => {
      for (;;) {
        if (control.cancelRequested) {
          throw new JobCancelledError(`Job ${record.id} cancelled`, { correlationId });
        }
        if (!control.paused) break;
        await this.#sleep(this.#checkpointPollMs);
      }
      tracker.checkElapsed();
    };
    const ctx: JobContext = {
      jobId: record.id,
      kind: record.kind,
      projectId: record.projectId,
      correlationId,
      params: record.params,
      budget,
      log: withCorrelation(this.#logger, correlationId),
      checkpoint,
      report: (progress: unknown): void => {
        this.#jobs.update(record.id, { progress });
        this.addEvent(record.id, "progress", { progress });
      },
      useActions: (count = 1): void => {
        tracker.useActions(count);
      },
      useTokens: (count: number): void => {
        tracker.useTokens(count);
      },
      get actions(): number {
        return tracker.actions;
      },
      get tokens(): number {
        return tracker.tokens;
      },
      get elapsedMs(): number {
        return tracker.elapsedMs;
      },
    };

    const promise = (async () => {
      try {
        await handler(ctx);
        this.#finalize(record.id, "finished", undefined, "status_changed", "running");
      } catch (error) {
        if (error instanceof JobCancelledError) {
          this.#finalize(record.id, "cancelled", undefined, "status_changed", "cancelling");
        } else if (error instanceof BudgetExceededError) {
          this.addEvent(record.id, "budget_exceeded", { message: error.message });
          this.#finalize(record.id, "failed", sanitizeString(error.message), "status_changed", "running");
        } else {
          const info = toErrorInfo(error);
          this.#logger.error({ jobId: record.id, error: info }, "Job handler failed");
          this.#finalize(record.id, "failed", sanitizeString(info.message), "status_changed", "running");
        }
      } finally {
        this.#controls.delete(record.id);
        this.#running.delete(record.id);
        this.schedulePump();
      }
    })();
    this.#running.set(record.id, { promise });
  }

  #heartbeat(): void {
    for (const jobId of this.#running.keys()) {
      // update() with an empty patch refreshes updated_at (heartbeat).
      this.#jobs.update(jobId, {});
    }
  }
}