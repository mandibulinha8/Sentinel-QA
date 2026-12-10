import { SentinelError } from "@sentinelqa/core";

/** Runtime/job-layer error taxonomy (ADR-0008). */

/** Thrown at a job checkpoint when cancellation was requested. */
export class JobCancelledError extends SentinelError {
  constructor(message = "Job cancelled", options?: ConstructorParameters<typeof SentinelError>[2]) {
    super("JOB_CANCELLED", message, options);
  }
}

/** Invalid state transition (e.g. resume a job that is not paused). */
export class JobStateError extends SentinelError {
  constructor(message: string, options?: ConstructorParameters<typeof SentinelError>[2]) {
    super("JOB_STATE_INVALID", message, options);
  }
}