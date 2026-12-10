import type { SentinelConfig } from "@sentinelqa/config";

/**
 * Sanitized settings view for the UI (ADR-0007 #7): never exposes API keys,
 * master key material or resolved secrets — only configuration shape and
 * whether a key source is present.
 */

export interface SettingsView {
  dataDir: string;
  log: { level: string };
  server: { host: string; port: number };
  browser: SentinelConfig["browser"];
  locatorPolicy: SentinelConfig["locatorPolicy"];
  budgets: SentinelConfig["budgets"];
  ai: {
    providers: Array<{
      id: string;
      name: string;
      kind: string;
      baseUrl: string;
      apiKeyEnv: string | null;
      apiKeyPresent: boolean;
      timeoutMs: number;
      maxRetries: number;
      concurrency: number;
    }>;
    models: SentinelConfig["ai"]["models"];
    defaultRoles: SentinelConfig["ai"]["defaultRoles"];
  };
  security: { masterKeyEnv: string };
}

export function buildSettingsView(config: SentinelConfig): SettingsView {
  return {
    dataDir: config.dataDir,
    log: { level: config.log.level },
    server: { host: config.server.host, port: config.server.port },
    browser: config.browser,
    locatorPolicy: config.locatorPolicy,
    budgets: config.budgets,
    ai: {
      providers: config.ai.providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        kind: provider.kind,
        baseUrl: provider.baseUrl,
        apiKeyEnv: provider.apiKeyEnv ?? null,
        apiKeyPresent: provider.apiKeyEnv !== undefined && (process.env[provider.apiKeyEnv] ?? "") !== "",
        timeoutMs: provider.timeoutMs,
        maxRetries: provider.maxRetries,
        concurrency: provider.concurrency,
      })),
      models: config.ai.models,
      defaultRoles: config.ai.defaultRoles,
    },
    security: { masterKeyEnv: config.security.masterKeyEnv },
  };
}