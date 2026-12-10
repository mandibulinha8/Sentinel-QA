import type { JobStatus } from "../api";

const STATUS_CLASS: Record<JobStatus, string> = {
  queued: "badge badge-queued",
  running: "badge badge-running",
  paused: "badge badge-paused",
  cancelling: "badge badge-cancelling",
  cancelled: "badge badge-cancelled",
  finished: "badge badge-finished",
  failed: "badge badge-failed",
};

export function StatusBadge({ status }: { status: JobStatus | string }) {
  const className = STATUS_CLASS[status as JobStatus] ?? "badge badge-unknown";
  return <span className={className}>{status}</span>;
}

export function AiStatusBadge({ status }: { status: string }) {
  const className =
    status === "ok" ? "badge badge-finished" : status === "error" ? "badge badge-failed" : status === "rejected" ? "badge badge-cancelling" : "badge badge-paused";
  return <span className={className}>{status}</span>;
}