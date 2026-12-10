import { z } from "zod";

/**
 * Global configuration schema (ADR-0001..ADR-0012).
 *
 * Loaded from an optional JSON file plus environment overrides, validated with
 * Zod. Everything has sane defaults so an empty configuration is valid.
 * Project-level settings are stored in the database (settings/projects tables)
 * and merged on top by the server layer in later phases.
 *
 * Note on Zod 4: `.default(value)` requires a value matching the OUTPUT type,
 * so nested object sections are declared optional here and filled by
 * `parseConfig` (which re-parses each section, applying its internal
 * defaults). Keep that in mind when editing sections.
 */

export const logConfigSchema = z.object({
  level: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
});

export const serverConfigSchema = z.object({
  host: z.string().min(1).default("127.0.0.1"),
  port: z.number().int().min(1).max(65535).default(8080),
});

const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

export const browserConfigSchema = z.object({
  defaultBrowser: z.enum(["chromium", "firefox", "webkit"]).default("chromium"),
  headless: z.boolean().default(true),
  viewport: z
    .object({
      width: z.number().int().positive().default(DEFAULT_VIEWPORT.width),
      height: z.number().int().positive().default(DEFAULT_VIEWPORT.height),
    })
    .default(DEFAULT_VIEWPORT),
  captureTraces: z.boolean().default(true),
  captureScreenshots: z.boolean().default(true),
  captureConsole: z.boolean().default(true),
  actionTimeoutMs: z.number().int().positive().default(15_000),
  navigationTimeoutMs: z.number().int().positive().default(30_000),
});

/**
 * Locator resolution policy (ADR-0006). Strategies are tried in this exact
 * order; "ai" is only ever used by discovery/maintenance, never at runtime.
 */
export const locatorStrategySchema = z.enum(["testid", "role", "label", "id", "attribute", "css", "ai"]);
export type LocatorStrategy = z.infer<typeof locatorStrategySchema>;

export const DEFAULT_LOCATOR_STRATEGIES: readonly LocatorStrategy[] = ["testid", "role", "label", "id", "attribute", "css"];

export const locatorPolicySchema = z.object({
  enabledStrategies: z.array(locatorStrategySchema).min(1).default([...DEFAULT_LOCATOR_STRATEGIES]),
  /** AI-assisted resolution is restricted to discovery/maintenance processes. */
  allowAiAssisted: z.boolean().default(false),
  /** Reject generated classes, positions, nth-child and structural XPath. */
  forbidFragile: z.boolean().default(true),
  /** What to do when several plausible candidates exist: flag for review or hard fail. */
  ambiguityPolicy: z.enum(["flag", "fail"]).default("flag"),
});

export const budgetsSchema = z.object({
  defaultMaxActions: z.number().int().positive().default(200),
  defaultMaxMinutes: z.number().int().positive().default(30),
  defaultMaxTokens: z.number().int().positive().default(200_000),
  defaultMaxDepth: z.number().int().positive().default(10),
  maxConcurrentJobs: z.number().int().positive().default(2),
});

export const aiModelCapabilitiesSchema = z.object({
  structuredOutput: z.enum(["none", "json_object", "json_schema"]).default("none"),
  vision: z.boolean().default(false),
  toolCalling: z.boolean().default(false),
});
export type AiModelCapabilities = z.infer<typeof aiModelCapabilitiesSchema>;

/** Keep in sync with the field defaults of aiModelCapabilitiesSchema. */
const CAPABILITIES_DEFAULT: AiModelCapabilities = {
  structuredOutput: "none",
  vision: false,
  toolCalling: false,
};

export const aiModelRoleSchema = z.enum(["reasoning", "light", "coding", "vision"]);

export const aiProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: z.literal("openai-compatible"),
  /** e.g. http://localhost:11434/v1 or https://api.openai.com/v1 */
  baseUrl: z.url(),
  /** Name of the environment variable holding the API key (never the key itself). */
  apiKeyEnv: z.string().min(1).optional(),
  timeoutMs: z.number().int().positive().default(60_000),
  maxRetries: z.number().int().min(0).max(5).default(2),
  concurrency: z.number().int().positive().default(2),
});
export type AiProviderConfig = z.infer<typeof aiProviderSchema>;

export const aiModelSchema = z.object({
  /** Unique logical id referenced by defaultRoles and by task configuration. */
  id: z.string().min(1),
  /** Model identifier as understood by the provider API. */
  modelId: z.string().min(1),
  providerId: z.string().min(1),
  roles: z.array(aiModelRoleSchema).min(1),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  capabilities: aiModelCapabilitiesSchema.default(CAPABILITIES_DEFAULT),
});
export type AiModelConfig = z.infer<typeof aiModelSchema>;

export const aiConfigSchema = z
  .object({
    providers: z.array(aiProviderSchema).default([]),
    models: z.array(aiModelSchema).default([]),
    defaultRoles: z
      .object({
        reasoning: z.string().min(1).optional(),
        light: z.string().min(1).optional(),
        coding: z.string().min(1).optional(),
        vision: z.string().min(1).optional(),
      })
      .default({}),
  })
  .superRefine((ai, ctx) => {
    const providerIds = new Set<string>();
    ai.providers.forEach((provider, index) => {
      if (providerIds.has(provider.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate ai provider id "${provider.id}"`,
          path: ["providers", index, "id"],
        });
      }
      providerIds.add(provider.id);
    });

    const modelIds = new Set<string>();
    ai.models.forEach((model, index) => {
      if (modelIds.has(model.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate ai model id "${model.id}"`,
          path: ["models", index, "id"],
        });
      }
      modelIds.add(model.id);
      if (!providerIds.has(model.providerId)) {
        ctx.addIssue({
          code: "custom",
          message: `Model "${model.id}" references unknown provider "${model.providerId}"`,
          path: ["models", index, "providerId"],
        });
      }
    });

    for (const role of ["reasoning", "light", "coding", "vision"] as const) {
      const reference = ai.defaultRoles[role];
      if (reference !== undefined && !modelIds.has(reference)) {
        ctx.addIssue({
          code: "custom",
          message: `ai.defaultRoles.${role} references unknown model id "${reference}"`,
          path: ["defaultRoles", role],
        });
      }
    }
  });
export type AiConfig = z.infer<typeof aiConfigSchema>;

export const securityConfigSchema = z.object({
  /** Environment variable that holds the master key used to encrypt secrets. */
  masterKeyEnv: z.string().min(1).default("SENTINELQA_MASTER_KEY"),
  /** If true and the master key is missing, generate one under dataDir (local use). */
  allowGeneratedMasterKey: z.boolean().default(true),
});
export type SecurityConfig = z.infer<typeof securityConfigSchema>;

/** Shape accepted as raw input (everything optional). */
const rawConfigSchema = z
  .object({
    schemaVersion: z.literal("1").optional(),
    dataDir: z.string().min(1).optional(),
    log: logConfigSchema.optional(),
    server: serverConfigSchema.optional(),
    browser: browserConfigSchema.optional(),
    locatorPolicy: locatorPolicySchema.optional(),
    budgets: budgetsSchema.optional(),
    ai: aiConfigSchema.optional(),
    security: securityConfigSchema.optional(),
  })
  .superRefine((raw, ctx) => {
    const strategies = raw.locatorPolicy?.enabledStrategies;
    if (strategies !== undefined && new Set(strategies).size !== strategies.length) {
      ctx.addIssue({
        code: "custom",
        message: "locatorPolicy.enabledStrategies contains duplicates",
        path: ["locatorPolicy", "enabledStrategies"],
      });
    }
  });

export interface SentinelConfig {
  schemaVersion: "1";
  dataDir: string;
  log: z.infer<typeof logConfigSchema>;
  server: z.infer<typeof serverConfigSchema>;
  browser: z.infer<typeof browserConfigSchema>;
  locatorPolicy: z.infer<typeof locatorPolicySchema>;
  budgets: z.infer<typeof budgetsSchema>;
  ai: AiConfig;
  security: SecurityConfig;
}

export interface ConfigIssue {
  path: (string | number)[];
  message: string;
}

export type ConfigParseResult =
  | { success: true; config: SentinelConfig }
  | { success: false; issues: ConfigIssue[] };

/** Validates raw configuration and fills in all defaults. */
export function parseConfig(raw: unknown): ConfigParseResult {
  const parsed = rawConfigSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      success: false,
      issues: parsed.error.issues.map((issue) => ({
        path: [...issue.path] as (string | number)[],
        message: issue.message,
      })),
    };
  }
  const raw_ = parsed.data;
  return {
    success: true,
    config: {
      schemaVersion: "1",
      dataDir: raw_.dataDir ?? "./data",
      log: logConfigSchema.parse(raw_.log ?? {}),
      server: serverConfigSchema.parse(raw_.server ?? {}),
      browser: browserConfigSchema.parse(raw_.browser ?? {}),
      locatorPolicy: locatorPolicySchema.parse(raw_.locatorPolicy ?? {}),
      budgets: budgetsSchema.parse(raw_.budgets ?? {}),
      ai: aiConfigSchema.parse(raw_.ai ?? {}),
      security: securityConfigSchema.parse(raw_.security ?? {}),
    },
  };
}