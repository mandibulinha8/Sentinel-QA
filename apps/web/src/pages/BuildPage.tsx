import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * AI Test Builder launch page (instructions §13, phase 6): select approved
 * test cases and the target application, then run a "build" job. The job
 * interprets each case against the knowledge base (Element Registry + KB),
 * assembles Test IR, compiles, executes and applies bounded corrections.
 * Built tests land in the Tests section as drafts (review lifecycle).
 */

export function BuildPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const [projectId, setProjectId] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [selectedCases, setSelectedCases] = useState<Set<string>>(new Set());
  const [execute, setExecute] = useState(true);

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const cases = useQuery({
    queryKey: ["test-cases", selectedProjectId, "approved"],
    queryFn: () => api.design.testCases(selectedProjectId, { status: "approved" }),
    enabled: selectedProjectId !== "",
  });

  const launch = useMutation({
    mutationFn: () =>
      api.jobs.submit({
        kind: "build",
        projectId: selectedProjectId,
        params: {
          startUrl,
          execute,
          ...(selectedCases.size > 0 ? { caseIds: [...selectedCases] } : {}),
        },
      }),
  });

  const toggleCase = (caseId: string): void => {
    setSelectedCases((current) => {
      const next = new Set(current);
      if (next.has(caseId)) next.delete(caseId);
      else next.add(caseId);
      return next;
    });
  };

  return (
    <>
      <PageHeader
        title="Test Builder"
        subtitle="Automate approved test cases: knowledge retrieval → IR → compile → execute → bounded correction"
      />

      <div className="card" style={{ maxWidth: 860 }}>
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length === 0 && (
          <p className="state error" role="alert" data-testid="build-no-project">
            Create a project first (Projects section) before building.
          </p>
        )}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <form
            data-testid="build-form"
            onSubmit={(event) => {
              event.preventDefault();
              launch.mutate();
            }}
          >
            <label htmlFor="build-project">Project</label>
            <select
              id="build-project"
              data-testid="build-project-select"
              value={selectedProjectId}
              onChange={(event) => {
                setProjectId(event.target.value);
                setSelectedCases(new Set());
              }}
            >
              {projects.data.items.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>

            <label htmlFor="build-start-url">Target application URL</label>
            <input
              id="build-start-url"
              data-testid="build-start-url-input"
              type="text"
              placeholder="http://127.0.0.1:4173/"
              value={startUrl}
              onChange={(event) => setStartUrl(event.target.value)}
              required
            />

            <h3>Approved test cases</h3>
            {cases.isPending && <LoadingState />}
            {cases.isError && <ErrorState error={cases.error} />}
            {cases.isSuccess && cases.data.items.length === 0 && (
              <p data-testid="build-no-cases">
                No approved cases yet — approve cases in the <Link to="/test-cases">Test Cases</Link> section first.
              </p>
            )}
            {cases.isSuccess && cases.data.items.length > 0 && (
              <div data-testid="build-case-list">
                {cases.data.items.map((record) => (
                  <label className="checkbox-row" key={record.id} data-testid="build-case-row">
                    <input
                      type="checkbox"
                      data-testid={`build-case-checkbox-${record.id}`}
                      checked={selectedCases.has(record.id)}
                      onChange={() => toggleCase(record.id)}
                    />
                    <span>
                      {record.id} — {record.title}
                    </span>
                  </label>
                ))}
                <p className="muted">
                  {selectedCases.size === 0
                    ? "No case selected: the job will build every approved case."
                    : `${selectedCases.size} case(s) selected.`}
                </p>
              </div>
            )}

            <label className="checkbox-row" htmlFor="build-execute">
              <input
                id="build-execute"
                data-testid="build-execute-checkbox"
                type="checkbox"
                checked={execute}
                onChange={(event) => setExecute(event.target.checked)}
              />
              <span>Compile + execute + bounded corrections (uncheck for IR build only)</span>
            </label>

            <p className="muted">
              The builder never modifies assertions or expected results: corrections are bounded to implementation
              details (timeouts). Built tests enter the Tests review lifecycle as drafts.
            </p>

            <button type="submit" data-testid="build-submit" disabled={launch.isPending || startUrl.trim() === ""}>
              {launch.isPending ? "Launching…" : "Launch build"}
            </button>
            {launch.isError && <ErrorState error={launch.error} />}
            {launch.isSuccess && (
              <p data-testid="build-launched">
                Build job{" "}
                <Link data-testid="build-job-link" to={`/jobs/${launch.data.id}`}>
                  {launch.data.id}
                </Link>{" "}
                launched — watch progress in the job detail; built tests appear under Tests (draft).
              </p>
            )}
          </form>
        )}
      </div>
    </>
  );
}
