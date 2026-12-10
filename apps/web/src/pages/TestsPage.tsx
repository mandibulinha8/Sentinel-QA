import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type TestStatus } from "../api";
import { EmptyState, ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Recorded/generated tests per project (phase 4): review lifecycle
 * (draft → approved → archived) and detected reusable flows.
 */

const STATUS_FILTERS: Array<{ value: TestStatus | ""; label: string }> = [
  { value: "", label: "All" },
  { value: "draft", label: "Draft" },
  { value: "approved", label: "Approved" },
  { value: "archived", label: "Archived" },
];

export function TestsPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const [projectId, setProjectId] = useState("");
  const [status, setStatus] = useState<TestStatus | "">("");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  async function exportTests(): Promise<void> {
    if (selectedProjectId === "") return;
    setExporting(true);
    setExportError(null);
    try {
      const bundle = await api.tests.export(selectedProjectId);
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${bundle.project.name.replace(/\s+/g, "-").toLowerCase()}-tests.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : String(error));
    } finally {
      setExporting(false);
    }
  }

  const tests = useQuery({
    queryKey: ["tests", selectedProjectId, status],
    queryFn: () => api.tests.list(selectedProjectId, status === "" ? {} : { status }),
    enabled: selectedProjectId !== "",
  });

  const flows = useQuery({
    queryKey: ["flows", selectedProjectId],
    queryFn: () => api.tests.flows(selectedProjectId),
    enabled: selectedProjectId !== "",
  });

  return (
    <>
      <PageHeader
        title="Tests"
        subtitle="Recorded and generated Test IR: review steps and provenance, add explicit assertions, approve"
        actions={
          <button
            type="button"
            data-testid="tests-export-button"
            onClick={() => void exportTests()}
            disabled={selectedProjectId === "" || exporting}
          >
            {exporting ? "Exporting…" : "Export tests"}
          </button>
        }
      />
      {exportError !== null && (
        <p className="state error" role="alert" data-testid="tests-export-error">
          {exportError}
        </p>
      )}

      <div className="card" style={{ maxWidth: 860 }}>
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length === 0 && (
          <EmptyState>Create a project first to see recorded tests.</EmptyState>
        )}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <>
            <div className="form-row">
              <div>
                <label htmlFor="tests-project">Project</label>
                <select
                  id="tests-project"
                  data-testid="tests-project-select"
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
                <label htmlFor="tests-status">Status</label>
                <select
                  id="tests-status"
                  data-testid="tests-status-select"
                  value={status}
                  onChange={(event) => setStatus(event.target.value as TestStatus | "")}
                >
                  {STATUS_FILTERS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {tests.isPending && <LoadingState />}
            {tests.isError && <ErrorState error={tests.error} />}
            {tests.isSuccess && tests.data.items.length === 0 && (
              <EmptyState>No tests yet — record a flow in the Recorder section.</EmptyState>
            )}
            {tests.isSuccess && tests.data.items.length > 0 && (
              <table data-testid="tests-table">
                <thead>
                  <tr>
                    <th>Id</th>
                    <th>Name</th>
                    <th>Suite</th>
                    <th>Generated by</th>
                    <th>Status</th>
                    <th>Steps</th>
                  </tr>
                </thead>
                <tbody>
                  {tests.data.items.map((test) => (
                    <tr key={test.id} data-testid="test-row">
                      <td>
                        <Link to={`/tests/${encodeURIComponent(selectedProjectId)}/${encodeURIComponent(test.id)}`}>
                          {test.id}
                        </Link>
                      </td>
                      <td>{test.name}</td>
                      <td>{test.suite}</td>
                      <td>{test.ir.metadata.generatedBy ?? "manual"}</td>
                      <td>
                        <span className={`badge badge-${test.status}`} data-testid={`test-status-${test.id}`}>
                          {test.status}
                        </span>
                      </td>
                      <td>{test.ir.steps.length}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>

      <div className="card" style={{ maxWidth: 860 }}>
        <h2>Reusable flows</h2>
        {flows.isPending && <LoadingState />}
        {flows.isError && <ErrorState error={flows.error} />}
        {flows.isSuccess && flows.data.items.length === 0 && (
          <EmptyState>No reusable flows detected yet.</EmptyState>
        )}
        {flows.isSuccess && flows.data.items.length > 0 && (
          <ul data-testid="flows-list">
            {flows.data.items.map((flow) => (
              <li key={flow.id} data-testid="flow-item">
                <strong>{flow.name}</strong> <span className="muted">({flow.id})</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
