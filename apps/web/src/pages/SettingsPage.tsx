import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import { ErrorState, LoadingState, PageHeader } from "../components/States";

/** Settings section: sanitized effective configuration (read-only in phase 2). */
export function SettingsPage() {
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.settings() });

  if (settings.isPending) return <LoadingState />;
  if (settings.isError) return <ErrorState error={settings.error} />;
  const view = settings.data;

  return (
    <>
      <PageHeader title="Settings" subtitle="Effective global configuration (sanitized — no secrets)" />

      <div className="card">
        <h2>Server</h2>
        <dl className="detail-grid">
          <dt>Data dir</dt>
          <dd>
            <code>{view.dataDir}</code>
          </dd>
          <dt>Bind</dt>
          <dd>
            {view.server.host}:{view.server.port}
          </dd>
          <dt>Log level</dt>
          <dd>{view.log.level}</dd>
          <dt>Master key env</dt>
          <dd>
            <code>{view.security.masterKeyEnv}</code>
          </dd>
        </dl>
      </div>

      <div className="card">
        <h2>AI providers</h2>
        {view.ai.providers.length === 0 && <p className="muted">No providers configured (ai.providers is empty).</p>}
        {view.ai.providers.length > 0 && (
          <table data-testid="providers-table">
            <thead>
              <tr>
                <th>Id</th>
                <th>Name</th>
                <th>Base URL</th>
                <th>API key</th>
                <th>Timeout</th>
                <th>Retries</th>
                <th>Concurrency</th>
              </tr>
            </thead>
            <tbody>
              {view.ai.providers.map((provider) => (
                <tr key={provider.id}>
                  <td>{provider.id}</td>
                  <td>{provider.name}</td>
                  <td>
                    <code>{provider.baseUrl}</code>
                  </td>
                  <td>
                    {provider.apiKeyEnv === null
                      ? "none"
                      : provider.apiKeyPresent
                        ? `env ${provider.apiKeyEnv} (present)`
                        : `env ${provider.apiKeyEnv} (MISSING)`}
                  </td>
                  <td>{provider.timeoutMs}ms</td>
                  <td>{provider.maxRetries}</td>
                  <td>{provider.concurrency}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <h2>Models</h2>
        {view.ai.models.length === 0 && <p className="muted">No models configured (ai.models is empty).</p>}
        {view.ai.models.length > 0 && (
          <table data-testid="models-table">
            <thead>
              <tr>
                <th>Id</th>
                <th>Model</th>
                <th>Provider</th>
                <th>Roles</th>
                <th>Structured output</th>
                <th>Vision</th>
                <th>Tools</th>
              </tr>
            </thead>
            <tbody>
              {view.ai.models.map((model) => (
                <tr key={model.id}>
                  <td>{model.id}</td>
                  <td>
                    <code>{model.modelId}</code>
                  </td>
                  <td>{model.providerId}</td>
                  <td>{model.roles.join(", ")}</td>
                  <td>{model.capabilities.structuredOutput}</td>
                  <td>{model.capabilities.vision ? "yes" : "no"}</td>
                  <td>{model.capabilities.toolCalling ? "yes" : "no"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <h2>Default roles</h2>
        <ul className="chip-list">
          {(["reasoning", "light", "coding", "vision"] as const).map((role) => (
            <li key={role} className="chip">
              {role}: {view.ai.defaultRoles[role] ?? "—"}
            </li>
          ))}
        </ul>
      </div>

      <div className="card">
        <h2>Budgets & policies</h2>
        <dl className="detail-grid">
          <dt>Max concurrent jobs</dt>
          <dd>{view.budgets["maxConcurrentJobs"]}</dd>
          <dt>Default max actions</dt>
          <dd>{view.budgets["defaultMaxActions"]}</dd>
          <dt>Default max minutes</dt>
          <dd>{view.budgets["defaultMaxMinutes"]}</dd>
          <dt>Default max tokens</dt>
          <dd>{view.budgets["defaultMaxTokens"]}</dd>
          <dt>Locator strategies</dt>
          <dd>{JSON.stringify(view.locatorPolicy["enabledStrategies"])}</dd>
          <dt>Ambiguity policy</dt>
          <dd>{String(view.locatorPolicy["ambiguityPolicy"])}</dd>
          <dt>Forbid fragile selectors</dt>
          <dd>{view.locatorPolicy["forbidFragile"] ? "yes" : "no"}</dd>
        </dl>
      </div>
    </>
  );
}