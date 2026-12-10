import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type ProposalStatus, type RepairProposalRecord } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Intelligent Maintenance (instructions §15, phase 9): review repair
 * proposals and drive their lifecycle (approve / reject / apply / revert).
 * The original failure and the proposal evidence are always visible — repairs
 * are never hidden, and assertions are never touched.
 */

const STATUS_FILTERS: Array<{ value: ProposalStatus | ""; label: string }> = [
  { value: "", label: "All" },
  { value: "proposed", label: "Proposed" },
  { value: "approved", label: "Approved" },
  { value: "applied", label: "Applied" },
  { value: "rejected", label: "Rejected" },
  { value: "reverted", label: "Reverted" },
];

interface DiagnosisView {
  category?: string;
  confidence?: number;
  explanation?: string;
  repairable?: boolean;
  evidence?: { error?: string };
}

interface ChangeView {
  path: string;
  before: unknown;
  after: unknown;
}

export function MaintenancePage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const queryClient = useQueryClient();
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState<ProposalStatus | "">("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const proposals = useQuery({
    queryKey: ["maintenance-proposals", selectedProjectId, status],
    queryFn: () => api.maintenance.list(selectedProjectId, status === "" ? {} : { status }),
    enabled: selectedProjectId !== "",
  });

  const selected = useQuery({
    queryKey: ["maintenance-proposal", selectedProjectId, selectedId ?? ""],
    queryFn: () => api.maintenance.get(selectedProjectId, selectedId!),
    enabled: selectedProjectId !== "" && selectedId !== null,
  });

  function invalidate(): void {
    void queryClient.invalidateQueries({ queryKey: ["maintenance-proposals", selectedProjectId] });
    void queryClient.invalidateQueries({ queryKey: ["maintenance-proposal", selectedProjectId] });
  }

  const lifecycle = useMutation({
    mutationFn: async ({ proposalId, action }: { proposalId: string; action: "approve" | "reject" | "apply" | "revert" }) => {
      if (action === "approve") return api.maintenance.approve(selectedProjectId, proposalId);
      if (action === "reject") return api.maintenance.reject(selectedProjectId, proposalId);
      if (action === "apply") return api.maintenance.apply(selectedProjectId, proposalId);
      return api.maintenance.revert(selectedProjectId, proposalId);
    },
    onSuccess: invalidate,
  });

  const record: RepairProposalRecord | undefined = selected.data;
  const diagnosis: DiagnosisView | null = record !== undefined ? (record.diagnosis as DiagnosisView) : null;
  const changes: ChangeView[] = record !== undefined ? (record.changes as ChangeView[]) : [];

  return (
    <>
      <PageHeader
        title="Maintenance"
        subtitle="Failure diagnosis and reviewable self-healing proposals: approve, apply or revert — never hiding the original failure"
      />

      <div className="card" style={{ maxWidth: 960 }}>
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <div className="form-row">
            <div>
              <label htmlFor="maintenance-project">Project</label>
              <select
                id="maintenance-project"
                data-testid="maintenance-project-select"
                value={selectedProjectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {projects.data.items.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="maintenance-status">Status</label>
              <select
                id="maintenance-status"
                data-testid="maintenance-status-select"
                value={status}
                onChange={(event) => setStatus(event.target.value as ProposalStatus | "")}
              >
                {STATUS_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {proposals.isPending && <LoadingState />}
        {proposals.isError && <ErrorState error={proposals.error} />}
        {proposals.isSuccess && proposals.data.items.length === 0 && (
          <EmptyState>No repair proposals — run a maintenance job after a failing suite.</EmptyState>
        )}
        {proposals.isSuccess && proposals.data.items.length > 0 && (
          <table data-testid="maintenance-table">
            <thead>
              <tr>
                <th>Id</th>
                <th>Test</th>
                <th>Category</th>
                <th>Kind</th>
                <th>Confidence</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {proposals.data.items.map((item: RepairProposalRecord) => (
                <tr
                  key={item.id}
                  data-testid="maintenance-row"
                  className={selectedId === item.id ? "selected" : undefined}
                  onClick={() => setSelectedId(item.id)}
                >
                  <td>{item.id}</td>
                  <td>{item.testId}</td>
                  <td>{item.category}</td>
                  <td>{item.kind}</td>
                  <td>{item.confidence.toFixed(2)}</td>
                  <td>
                    <span className={`badge badge-${item.status}`} data-testid={`maintenance-status-${item.id}`}>
                      {item.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {selectedId !== null && (
        <div className="card" data-testid="maintenance-detail">
          {selected.isPending && <LoadingState />}
          {selected.isError && <ErrorState error={selected.error} />}
          {selected.isSuccess && record !== undefined && (
            <>
              <h2>
                {record.id} — {record.category}
              </h2>
              <dl className="detail-grid">
                <dt>Test</dt>
                <dd data-testid="proposal-test">{record.testId}</dd>
                <dt>Kind</dt>
                <dd>{record.kind}</dd>
                <dt>Element</dt>
                <dd data-testid="proposal-element">{record.elementLogicalId ?? "—"}</dd>
                <dt>Confidence</dt>
                <dd>{record.confidence.toFixed(2)}</dd>
                <dt>Status</dt>
                <dd>
                  <span className={`badge badge-${record.status}`}>{record.status}</span>
                </dd>
              </dl>

              {diagnosis !== null && (
                <>
                  <h3>Diagnosis</h3>
                  <p data-testid="proposal-explanation">{diagnosis.explanation}</p>
                  {diagnosis.evidence?.error !== undefined && (
                    <p data-testid="proposal-original-error" className="muted">
                      Original failure: <code>{diagnosis.evidence.error}</code>
                    </p>
                  )}
                </>
              )}

              {changes.length > 0 && (
                <>
                  <h3>Proposed changes</h3>
                  <ul data-testid="proposal-changes">
                    {changes.map((change, index) => (
                      <li key={index} data-testid="proposal-change">
                        <code>{change.path}</code>: <code>{JSON.stringify(change.before)}</code> →{" "}
                        <code>{JSON.stringify(change.after)}</code>
                      </li>
                    ))}
                  </ul>
                </>
              )}

              {record.validation !== null && record.validation !== undefined && (
                <p data-testid="proposal-validation" className="muted">
                  Validation: {JSON.stringify(record.validation)}
                </p>
              )}

              <div className="row-gap">
                <button
                  type="button"
                  data-testid="proposal-approve"
                  onClick={() => lifecycle.mutate({ proposalId: record.id, action: "approve" })}
                  disabled={record.status !== "proposed" || lifecycle.isPending}
                >
                  Approve
                </button>
                <button
                  type="button"
                  data-testid="proposal-apply"
                  onClick={() => lifecycle.mutate({ proposalId: record.id, action: "apply" })}
                  disabled={record.status !== "approved" || lifecycle.isPending}
                >
                  Apply
                </button>
                <button
                  type="button"
                  data-testid="proposal-revert"
                  onClick={() => lifecycle.mutate({ proposalId: record.id, action: "revert" })}
                  disabled={record.status !== "applied" || lifecycle.isPending}
                >
                  Revert
                </button>
                <button
                  type="button"
                  className="button-link"
                  data-testid="proposal-reject"
                  onClick={() => lifecycle.mutate({ proposalId: record.id, action: "reject" })}
                  disabled={(record.status !== "proposed" && record.status !== "approved") || lifecycle.isPending}
                >
                  Reject
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
