import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { ErrorState, LoadingState, PageHeader } from "../components/States";

/**
 * Application Explorer (instructions §7): launches a real exploration job
 * against a start URL. The job runs in the server process (real browser);
 * progress streams live through the Jobs section via SSE.
 *
 * Authenticated exploration (phase 10 extension): an optional project
 * credential makes the explorer log in deterministically and continue from
 * the authenticated state. Secrets are typed once into the server (encrypted
 * at rest) and never displayed afterwards.
 */
export function ExplorerPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => api.projects.list() });

  const [projectId, setProjectId] = useState("");
  const [startUrl, setStartUrl] = useState("");
  const [credentialId, setCredentialId] = useState("");
  const [maxActions, setMaxActions] = useState("30");
  const [maxStates, setMaxStates] = useState("15");
  const [settleMs, setSettleMs] = useState("300");

  const selectedProjectId = projectId === "" ? (projects.data?.items[0]?.id ?? "") : projectId;

  const credentials = useQuery({
    queryKey: ["credentials", selectedProjectId],
    queryFn: () => api.credentials.list(selectedProjectId),
    enabled: selectedProjectId !== "",
  });

  const [newCredential, setNewCredential] = useState({ name: "", username: "", secret: "" });
  const createCredential = useMutation({
    mutationFn: () =>
      api.credentials.create(selectedProjectId, {
        name: newCredential.name,
        username: newCredential.username === "" ? null : newCredential.username,
        secret: newCredential.secret,
      }),
    onSuccess: (record) => {
      void queryClient.invalidateQueries({ queryKey: ["credentials", selectedProjectId] });
      setCredentialId(record.id);
      setNewCredential({ name: "", username: "", secret: "" });
    },
  });

  const launch = useMutation({
    mutationFn: () =>
      api.jobs.submit({
        kind: "explore",
        projectId: selectedProjectId,
        params: {
          startUrl,
          ...(credentialId !== "" ? { credentialId } : {}),
          maxActions: Number.parseInt(maxActions, 10) || undefined,
          maxStates: Number.parseInt(maxStates, 10) || undefined,
          settleMs: Number.parseInt(settleMs, 10) || undefined,
        },
      }),
    onSuccess: (job) => {
      navigate(`/jobs/${job.id}`);
    },
  });

  return (
    <>
      <PageHeader
        title="Explorer"
        subtitle="Autonomous exploration of a real application: discovers pages, states, forms and endpoints into the knowledge graph"
      />

      <div className="card" style={{ maxWidth: 720 }}>
        {projects.isPending && <LoadingState />}
        {projects.isError && <ErrorState error={projects.error} />}
        {projects.isSuccess && projects.data.items.length === 0 && (
          <p className="state error" role="alert" data-testid="explorer-no-project">
            Create a project first (Projects section) before exploring.
          </p>
        )}
        {projects.isSuccess && projects.data.items.length > 0 && (
          <form
            data-testid="exploration-form"
            onSubmit={(event) => {
              event.preventDefault();
              launch.mutate();
            }}
          >
            <label htmlFor="explore-project">Project</label>
            <select
              id="explore-project"
              data-testid="explore-project-select"
              value={selectedProjectId}
              onChange={(event) => setProjectId(event.target.value)}
            >
              {projects.data.items.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>

            <label htmlFor="explore-url">Start URL</label>
            <input
              id="explore-url"
              data-testid="explore-url-input"
              type="url"
              required
              placeholder="http://localhost:5199/"
              value={startUrl}
              onChange={(event) => setStartUrl(event.target.value)}
            />

            <label htmlFor="explore-credential">Credentials (optional — authenticated exploration)</label>
            <select
              id="explore-credential"
              data-testid="explore-credential-select"
              value={credentialId}
              onChange={(event) => setCredentialId(event.target.value)}
            >
              <option value="">No login (anonymous)</option>
              {(credentials.data?.items ?? []).map((credential) => (
                <option key={credential.id} value={credential.id}>
                  {credential.name}
                  {credential.username !== null ? ` (${credential.username})` : ""}
                </option>
              ))}
            </select>
            <p className="muted" data-testid="explore-credential-hint">
              When selected, the explorer logs in deterministically on the start page (if it has a login form)
              and keeps exploring the authenticated area. The secret is encrypted at rest and never displayed
              again.
            </p>

            <details data-testid="explore-credential-new">
              <summary>Add a testing credential</summary>
              <div className="form-row">
                <div>
                  <label htmlFor="cred-name">Name</label>
                  <input
                    id="cred-name"
                    data-testid="cred-name-input"
                    type="text"
                    required
                    value={newCredential.name}
                    onChange={(event) => setNewCredential((prev) => ({ ...prev, name: event.target.value }))}
                  />
                </div>
                <div>
                  <label htmlFor="cred-username">Username / email</label>
                  <input
                    id="cred-username"
                    data-testid="cred-username-input"
                    type="text"
                    value={newCredential.username}
                    onChange={(event) => setNewCredential((prev) => ({ ...prev, username: event.target.value }))}
                  />
                </div>
                <div>
                  <label htmlFor="cred-secret">Secret</label>
                  <input
                    id="cred-secret"
                    data-testid="cred-secret-input"
                    type="password"
                    required
                    value={newCredential.secret}
                    onChange={(event) => setNewCredential((prev) => ({ ...prev, secret: event.target.value }))}
                  />
                </div>
              </div>
              <button
                type="button"
                data-testid="cred-create-button"
                disabled={selectedProjectId === "" || createCredential.isPending || newCredential.name === "" || newCredential.secret === ""}
                onClick={() => createCredential.mutate()}
              >
                {createCredential.isPending ? "Saving…" : "Save credential"}
              </button>
              {createCredential.isError && <ErrorState error={createCredential.error} />}
            </details>

            <div className="form-row">
              <div>
                <label htmlFor="explore-actions">Max actions</label>
                <input
                  id="explore-actions"
                  data-testid="explore-max-actions"
                  type="number"
                  min={1}
                  max={500}
                  value={maxActions}
                  onChange={(event) => setMaxActions(event.target.value)}
                />
              </div>
              <div>
                <label htmlFor="explore-states">Max states</label>
                <input
                  id="explore-states"
                  data-testid="explore-max-states"
                  type="number"
                  min={1}
                  max={200}
                  value={maxStates}
                  onChange={(event) => setMaxStates(event.target.value)}
                />
              </div>
              <div>
                <label htmlFor="explore-settle">Settle (ms)</label>
                <input
                  id="explore-settle"
                  data-testid="explore-settle-ms"
                  type="number"
                  min={0}
                  max={5000}
                  value={settleMs}
                  onChange={(event) => setSettleMs(event.target.value)}
                />
              </div>
            </div>

            <p className="muted">
              Safety: destructive actions (delete/logout…) and off-origin links are never activated. Destructive
              exploration requires explicit authorization.
            </p>

            <button type="submit" data-testid="explore-submit" disabled={launch.isPending}>
              {launch.isPending ? "Launching…" : "Launch exploration"}
            </button>
            {launch.isError && <ErrorState error={launch.error} />}
            {launch.isSuccess && <p data-testid="exploration-launched">Job {launch.data.id} launched — following it…</p>}
          </form>
        )}
      </div>
    </>
  );
}
