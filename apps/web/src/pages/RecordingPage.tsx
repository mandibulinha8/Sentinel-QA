import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api, type RecordedAction } from "../api";
import { ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Intelligent Recorder (instructions §12, Phase 4): starts a "record" job
 * against a start URL, then lets the QA drive the recorded page through the
 * bounded interaction channel while actions stream in live. Stopping the
 * recording finalizes conversion to Test IR + element registration inside
 * the job; the review then happens in the Tests section.
 */

interface InteractionDraft {
  kind: "click" | "fill" | "select" | "check" | "goto";
  testId: string;
  value: string;
  checked: boolean;
}

function describeAction(action: RecordedAction): string {
  switch (action.kind) {
    case "navigate":
      return `navigate → ${action.url ?? ""}`;
    case "click":
      return `click ${action.target?.logicalId ?? "(element)"}`;
    case "fill":
      return `fill ${action.target?.logicalId ?? "(field)"} = "${action.value ?? ""}"`;
    case "select":
      return `select ${action.target?.logicalId ?? "(field)"} = "${action.value ?? ""}"`;
    case "check":
      return `${action.checked ? "check" : "uncheck"} ${action.target?.logicalId ?? "(control)"}`;
    case "submit":
      return "form submit";
  }
}

export function RecordingPage() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });
  const [projectId, setProjectId] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [testName, setTestName] = useState("");
  const [namespace, setNamespace] = useState("");
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [draft, setDraft] = useState<InteractionDraft>({ kind: "click", testId: "", value: "", checked: true });

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const launch = useMutation({
    mutationFn: () =>
      api.jobs.submit({
        kind: "record",
        projectId: selectedProjectId,
        params: {
          startUrl,
          testName,
          ...(namespace !== "" ? { namespace } : {}),
        },
      }),
    onSuccess: (job) => setActiveJobId(job.id),
  });

  const job = useQuery({
    queryKey: ["job", activeJobId ?? ""],
    queryFn: () => api.jobs.get(activeJobId!),
    enabled: activeJobId !== null,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      // Stop polling once the job reached a terminal state.
      return status === "running" || status === "queued" ? 1000 : false;
    },
  });

  const recordingActive =
    activeJobId !== null && (job.data?.status === "running" || job.data?.status === "queued");

  const recording = useQuery({
    queryKey: ["recording", activeJobId ?? ""],
    queryFn: () => api.recordings.state(activeJobId!),
    enabled: recordingActive,
    refetchInterval: 1000,
    retry: false,
  });

  const startUrlForStop = recording.data?.startUrl ?? startUrl;
  const testIdForReview =
    typeof (job.data?.params as { testId?: string } | undefined)?.testId === "string"
      ? (job.data?.params as { testId: string }).testId
      : null;

  const interact = useMutation({
    mutationFn: () =>
      api.recordings.interact(activeJobId!, {
        kind: draft.kind,
        ...(draft.kind === "goto" ? { url: draft.value } : { testId: draft.testId }),
        ...(draft.kind === "fill" || draft.kind === "select" ? { value: draft.value } : {}),
        ...(draft.kind === "check" ? { checked: draft.checked } : {}),
      }),
  });

  const stop = useMutation({
    mutationFn: () => api.recordings.stop(activeJobId!),
  });

  const jobFinished = job.data?.status === "finished";
  const jobFailed = job.data?.status === "failed" || job.data?.status === "cancelled";

  return (
    <>
      <PageHeader
        title="Recorder"
        subtitle="Record human interactions with a real application: semantic identification, strict locator proposals, Test IR conversion"
      />

      {activeJobId === null && (
        <div className="card" style={{ maxWidth: 720 }}>
          {projects.isPending && <LoadingState />}
          {projects.isError && <ErrorState error={projects.error} />}
          {projects.isSuccess && projects.data.items.length === 0 && (
            <p className="state error" role="alert" data-testid="recorder-no-project">
              Create a project first (Projects section) before recording.
            </p>
          )}
          {projects.isSuccess && projects.data.items.length > 0 && (
            <form
              data-testid="recording-form"
              onSubmit={(event) => {
                event.preventDefault();
                launch.mutate();
              }}
            >
              <label htmlFor="record-project">Project</label>
              <select
                id="record-project"
                data-testid="record-project-select"
                value={selectedProjectId}
                onChange={(event) => setProjectId(event.target.value)}
              >
                {projects.data.items.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>

              <label htmlFor="record-url">Start URL</label>
              <input
                id="record-url"
                data-testid="record-url-input"
                type="url"
                required
                placeholder="http://localhost:5199/"
                value={startUrl}
                onChange={(event) => setStartUrl(event.target.value)}
              />

              <label htmlFor="record-test-name">Test name</label>
              <input
                id="record-test-name"
                data-testid="record-test-name-input"
                type="text"
                required
                placeholder="Login flow"
                value={testName}
                onChange={(event) => setTestName(event.target.value)}
              />

              <label htmlFor="record-namespace">Logical id namespace (optional)</label>
              <input
                id="record-namespace"
                data-testid="record-namespace-input"
                type="text"
                placeholder="e.g. checkout"
                value={namespace}
                onChange={(event) => setNamespace(event.target.value)}
              />

              <p className="muted">
                Interactions are bounded: only testid-targeted actions and same-origin navigation reach the
                recorded page. Observed behavior never becomes an approved expectation automatically.
              </p>

              <button type="submit" data-testid="record-start-button" disabled={launch.isPending}>
                {launch.isPending ? "Starting…" : "Start recording"}
              </button>
              {launch.isError && <ErrorState error={launch.error} />}
            </form>
          )}
        </div>
      )}

      {activeJobId !== null && (
        <div className="card" data-testid="recording-session">
          <h2>Recording session</h2>
          <dl className="detail-grid">
            <dt>Job</dt>
            <dd data-testid="recording-job-id">{activeJobId}</dd>
            <dt>Status</dt>
            <dd>
              <span className={`badge badge-${job.data?.status ?? "unknown"}`} data-testid="recording-job-status">
                {job.data?.status ?? "…"}
              </span>
            </dd>
            {recording.data !== undefined && (
              <>
                <dt>Recording</dt>
                <dd data-testid="recording-id">{recording.data.recordingId}</dd>
                <dt>Current page</dt>
                <dd data-testid="recording-current-url">{recording.data.currentUrl}</dd>
                <dt>Actions</dt>
                <dd data-testid="recording-action-count">{recording.data.actionCount}</dd>
              </>
            )}
          </dl>

          {recordingActive && recording.data !== undefined && (
            <>
              <form
                data-testid="interaction-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  interact.mutate();
                }}
              >
                <div className="form-row">
                  <div>
                    <label htmlFor="interaction-kind">Kind</label>
                    <select
                      id="interaction-kind"
                      data-testid="interaction-kind-select"
                      value={draft.kind}
                      onChange={(event) => setDraft({ ...draft, kind: event.target.value as InteractionDraft["kind"] })}
                    >
                      <option value="click">click</option>
                      <option value="fill">fill</option>
                      <option value="select">select</option>
                      <option value="check">check</option>
                      <option value="goto">goto</option>
                    </select>
                  </div>
                  {draft.kind !== "goto" && (
                    <div>
                      <label htmlFor="interaction-testid">data-testid</label>
                      <input
                        id="interaction-testid"
                        data-testid="interaction-testid-input"
                        type="text"
                        required
                        placeholder="login.submit"
                        value={draft.testId}
                        onChange={(event) => setDraft({ ...draft, testId: event.target.value })}
                      />
                    </div>
                  )}
                  {(draft.kind === "fill" || draft.kind === "select" || draft.kind === "goto") && (
                    <div>
                      <label htmlFor="interaction-value">{draft.kind === "goto" ? "URL" : "Value"}</label>
                      <input
                        id="interaction-value"
                        data-testid="interaction-value-input"
                        type="text"
                        required
                        value={draft.value}
                        onChange={(event) => setDraft({ ...draft, value: event.target.value })}
                      />
                    </div>
                  )}
                  {draft.kind === "check" && (
                    <div>
                      <label htmlFor="interaction-checked">State</label>
                      <select
                        id="interaction-checked"
                        data-testid="interaction-checked-select"
                        value={draft.checked ? "true" : "false"}
                        onChange={(event) => setDraft({ ...draft, checked: event.target.value === "true" })}
                      >
                        <option value="true">checked</option>
                        <option value="false">unchecked</option>
                      </select>
                    </div>
                  )}
                </div>
                <button type="submit" data-testid="interaction-send-button" disabled={interact.isPending}>
                  {interact.isPending ? "Sending…" : "Send interaction"}
                </button>
                {interact.isError && <ErrorState error={interact.error} />}
              </form>

              <h3>Recorded actions</h3>
              {recording.data.actions.length === 0 ? (
                <p className="state muted" data-testid="recording-no-actions">
                  No actions recorded yet — send an interaction.
                </p>
              ) : (
                <ol className="timeline" data-testid="recording-actions">
                  {recording.data.actions.map((action, index) => (
                    <li key={`${action.at}-${index}`} data-testid="recorded-action-item">
                      <span className="timeline-type">{describeAction(action)}</span>
                    </li>
                  ))}
                </ol>
              )}

              <button
                type="button"
                data-testid="recording-stop-button"
                onClick={() => stop.mutate()}
                disabled={stop.isPending || recording.data.stopRequested}
              >
                {stop.isPending || recording.data.stopRequested ? "Stopping…" : "Stop recording"}
              </button>
              <p className="muted">
                Stopping finalizes the recording: Test IR conversion, element registration and flow detection run
                inside the job.
              </p>
            </>
          )}

          {jobFinished && selectedProjectId !== "" && (
            <div data-testid="recording-finished">
              <h3>Recording finished</h3>
              <p>
                The recorded test is ready for review.{" "}
                <Link className="button-link" to="/tests">
                  Review recorded tests
                </Link>
              </p>
              {testIdForReview !== null && (
                <p className="muted">
                  Next step: open the test <code>{testIdForReview}</code> in the Tests section, add explicit
                  assertions and approve it.
                </p>
              )}
            </div>
          )}
          {jobFailed && (
            <p className="state error" role="alert" data-testid="recording-job-error">
              The recording job ended with status "{job.data?.status}"
              {job.data?.error !== null ? `: ${job.data?.error}` : "."}
            </p>
          )}
        </div>
      )}

      {activeJobId !== null && (
        <p className="muted">
          <button
            type="button"
            className="button-link"
            data-testid="recording-new-session"
            onClick={() => {
              setActiveJobId(null);
              setStartUrl(startUrlForStop);
            }}
          >
            Start another recording
          </button>
        </p>
      )}
    </>
  );
}
