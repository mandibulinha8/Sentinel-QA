import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import { api, ApiRequestError, type JobEvent } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";

/** Job detail: record, control buttons (pause/resume/cancel) and event timeline. */
export function JobDetailPage() {
  const { id = "" } = useParams();
  const queryClient = useQueryClient();

  const job = useQuery({
    queryKey: ["job", id],
    queryFn: () => api.jobs.get(id),
    enabled: id !== "",
  });

  const events = useQuery({
    queryKey: ["job-events", id],
    queryFn: () => api.jobs.events(id, 500),
    enabled: id !== "",
  });

  const control = useMutation({
    mutationFn: async (action: "pause" | "resume" | "cancel") => {
      if (action === "pause") return api.jobs.pause(id);
      if (action === "resume") return api.jobs.resume(id);
      return api.jobs.cancel(id);
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["job", id] });
      void queryClient.invalidateQueries({ queryKey: ["job-events", id] });
      void queryClient.invalidateQueries({ queryKey: ["jobs"] });
    },
  });

  if (job.isPending) return <LoadingState />;
  if (job.isError) return <ErrorState error={job.error} />;
  const record = job.data;

  const canPause = record.status === "running" || record.status === "queued";
  const canResume = record.status === "paused";
  const canCancel = !["cancelled", "finished", "failed"].includes(record.status);

  const errorBody = control.error instanceof ApiRequestError ? control.error.apiError.message : null;

  return (
    <>
      <PageHeader
        title={`Job ${record.id.slice(0, 12)}…`}
        subtitle={`kind: ${record.kind} · correlation: ${record.correlationId ?? "—"}`}
        actions={
          <div className="row-gap">
            <Link to="/jobs" className="button-link">
              Back to jobs
            </Link>
            <a className="button-link" href={api.jobs.traceUrl(record.id)} data-testid="job-trace-link">
              Trace (JSONL)
            </a>
          </div>
        }
      />

      <div className="card">
        <dl className="detail-grid" data-testid="job-detail">
          <dt>Status</dt>
          <dd>
            <StatusBadge status={record.status} />
          </dd>
          <dt>Progress</dt>
          <dd>{record.progress === null ? "—" : <code>{JSON.stringify(record.progress)}</code>}</dd>
          <dt>Error</dt>
          <dd className={record.error !== null ? "error" : "muted"}>{record.error ?? "—"}</dd>
          <dt>Created</dt>
          <dd>{new Date(record.createdAt).toLocaleString()}</dd>
          <dt>Started</dt>
          <dd>{record.startedAt === null ? "—" : new Date(record.startedAt).toLocaleString()}</dd>
          <dt>Finished</dt>
          <dd>{record.finishedAt === null ? "—" : new Date(record.finishedAt).toLocaleString()}</dd>
          <dt>Params</dt>
          <dd>{record.params === null ? "—" : <code>{JSON.stringify(record.params)}</code>}</dd>
          <dt>Budget</dt>
          <dd>{record.budget === null ? "—" : <code>{JSON.stringify(record.budget)}</code>}</dd>
        </dl>

        <div className="row-gap" data-testid="job-controls">
          <button type="button" disabled={!canPause || control.isPending} onClick={() => control.mutate("pause")} data-testid="job-pause">
            Pause
          </button>
          <button type="button" disabled={!canResume || control.isPending} onClick={() => control.mutate("resume")} data-testid="job-resume">
            Resume
          </button>
          <button type="button" className="danger" disabled={!canCancel || control.isPending} onClick={() => control.mutate("cancel")} data-testid="job-cancel">
            Cancel
          </button>
          {errorBody !== null && (
            <p className="error" role="alert" data-testid="job-control-error">
              {errorBody}
            </p>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Event timeline</h2>
        {events.isPending && <LoadingState />}
        {events.isError && <ErrorState error={events.error} />}
        {events.isSuccess && events.data.items.length === 0 && <EmptyState>No events yet.</EmptyState>}
        {events.isSuccess && events.data.items.length > 0 && (
          <ol className="timeline" data-testid="job-events">
            {events.data.items.map((event: JobEvent) => (
              <li key={event.id} data-testid={`job-event-${event.seq}`}>
                <span className="timeline-time">{new Date(event.at).toLocaleTimeString()}</span>
                <span className="timeline-type">{event.type}</span>
                <span className="timeline-payload">{event.payload === null ? "" : JSON.stringify(event.payload)}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </>
  );
}