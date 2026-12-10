import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";
import { AiStatusBadge } from "../components/StatusBadge";

/** AI Activity section: real persisted ai_calls (tokens, latency, status). */
export function AiActivityPage() {
  const summary = useQuery({ queryKey: ["ai-summary"], queryFn: () => api.ai.summary() });
  const calls = useQuery({ queryKey: ["ai-calls"], queryFn: () => api.ai.list({ limit: 100 }) });

  return (
    <>
      <PageHeader title="AI Activity" subtitle="Every model call: tokens, latency, status and correlation" />

      <div className="summary-grid" data-testid="ai-summary">
        {summary.isPending && <LoadingState />}
        {summary.isError && <ErrorState error={summary.error} />}
        {summary.isSuccess && (
          <>
            <div className="summary-card">
              <span className="summary-value">{summary.data.totalCalls}</span>
              <span className="summary-label">calls</span>
            </div>
            <div className="summary-card">
              <span className="summary-value">{summary.data.errorCalls}</span>
              <span className="summary-label">errors</span>
            </div>
            <div className="summary-card">
              <span className="summary-value">{summary.data.promptTokens + summary.data.completionTokens}</span>
              <span className="summary-label">tokens (in {summary.data.promptTokens} / out {summary.data.completionTokens})</span>
            </div>
            <div className="summary-card">
              <span className="summary-value">{summary.data.averageLatencyMs === null ? "—" : `${summary.data.averageLatencyMs}ms`}</span>
              <span className="summary-label">avg latency</span>
            </div>
          </>
        )}
      </div>

      {summary.isSuccess && summary.data.byTask.length > 0 && (
        <div className="card">
          <h2>By task</h2>
          <ul className="chip-list">
            {summary.data.byTask.map((entry) => (
              <li key={entry.task} className="chip">
                {entry.task} · {entry.calls}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <h2>Recent calls</h2>
        {calls.isPending && <LoadingState />}
        {calls.isError && <ErrorState error={calls.error} />}
        {calls.isSuccess && calls.data.items.length === 0 && (
          <EmptyState>No AI calls yet. Calls appear here as soon as an intelligent task runs.</EmptyState>
        )}
        {calls.isSuccess && calls.data.items.length > 0 && (
          <table data-testid="ai-calls-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Task</th>
                <th>Provider / model</th>
                <th>Role</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Attempts</th>
                <th>Tokens</th>
                <th>Latency</th>
              </tr>
            </thead>
            <tbody>
              {calls.data.items.map((call) => (
                <tr key={call.id} data-testid="ai-call-row">
                  <td className="muted">{new Date(call.startedAt).toLocaleTimeString()}</td>
                  <td>{call.task}</td>
                  <td>
                    {call.providerId} / {call.modelId}
                  </td>
                  <td className="muted">{call.role ?? "—"}</td>
                  <td className="muted">{call.mode}</td>
                  <td>
                    <AiStatusBadge status={call.status} />
                  </td>
                  <td>{call.attempts}</td>
                  <td className="muted">
                    {call.promptTokens ?? "—"} / {call.completionTokens ?? "—"}
                  </td>
                  <td className="muted">{call.latencyMs === null ? "—" : `${call.latencyMs}ms`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}