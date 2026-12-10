import { z } from "zod";

/** Job orchestration contracts (ADR-0008). */

export const jobKindSchema = z.enum([
  "explore",
  "record",
  "design",
  "build",
  "compile",
  "run-suite",
  "quality",
  "maintenance",
]);
export type JobKind = z.infer<typeof jobKindSchema>;

export const jobStatusSchema = z.enum([
  "queued",
  "running",
  "paused",
  "cancelling",
  "cancelled",
  "finished",
  "failed",
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

export const TERMINAL_JOB_STATUSES = ["cancelled", "finished", "failed"] as const satisfies readonly JobStatus[];

export function isTerminalJobStatus(status: JobStatus): boolean {
  return (TERMINAL_JOB_STATUSES as readonly string[]).includes(status);
}

/** Control signals a running job must honor at its checkpoint boundaries. */
export const jobControlSchema = z.enum(["pause", "resume", "cancel"]);
export type JobControl = z.infer<typeof jobControlSchema>;