import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { api } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";
import { StatusBadge } from "../components/StatusBadge";

/** Jobs section: live list (SSE-invalidated by the App-level bridge). */
export function JobsPage() {
  const jobs = useQuery({
    queryKey: ["jobs"],
    queryFn: () => api.jobs.list({ limit: 100 }),
    refetchInterval: 10_000, // safety net; SSE drives the real-time updates
  });

  return (
    <>
      <PageHeader title="Jobs" subtitle="Long-running tasks with live progress (server-sent events)" />

      <div className="card">
        {jobs.isPending && <LoadingState />}
        {jobs.isError && <ErrorState error={jobs.error} />}
        {jobs.isSuccess && jobs.data.items.length === 0 && (
          <EmptyState>No jobs yet. Jobs appear here when a handler is submitted (exploration, design, build…).</EmptyState>
        )}
        {jobs.isSuccess && jobs.data.items.length > 0 && (
          <table data-testid="jobs-table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Kind</th>
                <th>Status</th>
                <th>Progress</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {jobs.data.items.map((job) => (
                <tr key={job.id} data-testid="job-row">
                  <td>
                    <Link to={`/jobs/${job.id}`} data-testid={`job-link-${job.id}`}>
                      <code>{job.id.slice(0, 12)}…</code>
                    </Link>
                  </td>
                  <td>{job.kind}</td>
                  <td>
                    <StatusBadge status={job.status} />
                  </td>
                  <td className="muted">{job.progress === null ? "—" : <code>{JSON.stringify(job.progress)}</code>}</td>
                  <td className="muted">{new Date(job.updatedAt).toLocaleTimeString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}