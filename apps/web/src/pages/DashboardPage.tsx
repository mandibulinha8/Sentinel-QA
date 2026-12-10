import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../api";
import { ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Dashboard (instructions §16, Phase 10): a single real view of the
 * automation state — coverage, executions, failures, flakiness and pending
 * maintenance proposals. Every number is aggregated from real persisted data.
 */

function StatCard({ label, value, testId }: { label: string; value: string | number; testId?: string }) {
  return (
    <div className="summary-card" data-testid={testId}>
      <span className="summary-value">{value}</span>
      <span className="summary-label">{label}</span>
    </div>
  );
}

export function DashboardPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const [projectId, setProjectId] = useState("");
  const selectedProjectId = projectId === "" ? undefined : projectId;

  const dashboard = useQuery({
    queryKey: ["dashboard", selectedProjectId ?? "all"],
    queryFn: () => api.dashboard.get(selectedProjectId),
    refetchInterval: 5000,
  });

  const data = dashboard.data;
  const coveragePercent =
    data !== undefined && data.coverage.requirementsTotal > 0
      ? Math.round((data.coverage.requirementsCovered / data.coverage.requirementsTotal) * 100)
      : 0;

  return (
    <>
      <PageHeader title="Dashboard" subtitle="Automation state at a glance: coverage, executions, failures, flakiness and pending proposals" />

      <div className="card" style={{ maxWidth: 720 }}>
        <div className="form-row">
          <div>
            <label htmlFor="dashboard-project">Project</label>
            <select
              id="dashboard-project"
              data-testid="dashboard-project-select"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              <option value="">All projects</option>
              {projects.data?.items.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {dashboard.isPending && <LoadingState />}
      {dashboard.isError && <ErrorState error={dashboard.error} />}
      {data !== undefined && (
        <>
          <div className="summary-grid" data-testid="dashboard-stats">
            <StatCard label="Projects" value={data.projects.total} testId="stat-projects" />
            <StatCard label="Tests" value={data.tests.total} testId="stat-tests" />
            <StatCard label="Executions" value={data.runs.total} testId="stat-runs" />
            <StatCard
              label="Failures"
              value={data.runs.totals.failed + data.runs.totals.flaky}
              testId="stat-failures"
            />
            <StatCard label="Flaky tests" value={data.flaky.length} testId="stat-flaky" />
            <StatCard label="Pending proposals" value={data.maintenance.proposed + data.maintenance.approved} testId="stat-proposals" />
            <StatCard label="Requirement coverage" value={`${coveragePercent}%`} testId="stat-coverage" />
          </div>

          <div className="card" data-testid="dashboard-runs">
            <h2>Recent executions</h2>
            {data.runs.recent.length === 0 && <p className="muted">No executions yet — run a suite from the Builder or Tests section.</p>}
            {data.runs.recent.length > 0 && (
              <table>
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Status</th>
                    <th>Passed</th>
                    <th>Failed</th>
                    <th>Flaky</th>
                    <th>Duration</th>
                  </tr>
                </thead>
                <tbody>
                  {data.runs.recent.map((run) => (
                    <tr key={run.id} data-testid="dashboard-run-row">
                      <td>{run.id}</td>
                      <td>
                        <span className={`badge badge-${run.status}`}>{run.status}</span>
                      </td>
                      <td>{run.passed}</td>
                      <td>{run.failed}</td>
                      <td>{run.flaky}</td>
                      <td>{(run.durationMs / 1000).toFixed(1)}s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {data.flaky.length > 0 && (
            <div className="card" data-testid="dashboard-flaky">
              <h2>Flaky tests</h2>
              <table>
                <thead>
                  <tr>
                    <th>Test</th>
                    <th>Results</th>
                    <th>Passed</th>
                    <th>Failed</th>
                  </tr>
                </thead>
                <tbody>
                  {data.flaky.map((item) => (
                    <tr key={item.testId} data-testid="dashboard-flaky-row">
                      <td>{item.testId}</td>
                      <td>{item.results}</td>
                      <td>{item.passed}</td>
                      <td>{item.failed}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="card" data-testid="dashboard-ai">
            <h2>AI activity</h2>
            <p className="muted">
              {data.ai.totalCalls} calls · {data.ai.okCalls} ok · {data.ai.errorCalls} errors · {data.ai.promptTokens + data.ai.completionTokens}{" "}
              tokens
            </p>
          </div>
        </>
      )}
    </>
  );
}
