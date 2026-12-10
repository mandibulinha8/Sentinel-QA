import { ValidationError, type SentinelLogger } from "@sentinelqa/core";
import { aiModelSchema, aiProviderSchema, type AiConfig } from "@sentinelqa/config";
import type { BackoffOptions } from "./backoff.js";
import { OpenAiCompatibleProvider, type OpenAiModelSettings } from "./openai.js";
import type { AiCallMetrics, AiChatRequest, AiChatResult, AiProvider, ResolvedModel } from "./types.js";

/**
 * AI service facade (ADR-0004): routes requests to the configured provider
 * by explicit model id or by role (defaultRoles), enforces per-provider
 * settings and wires the metrics sink used by the AI Activity UI.
 */

export interface AiServiceOptions {
  /** AI configuration section (providers, models, defaultRoles). */
  config: AiConfig;
  /** Resolves an API key from the environment variable named by apiKeyEnv. */
  resolveApiKey?: (apiKeyEnv: string) => string | undefined;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  backoff?: BackoffOptions;
  onCall?: (metrics: AiCallMetrics) => void;
  logger?: SentinelLogger;
}

export interface ResolvedModelReference {
  providerId: string;
  providerName: string;
  model: ResolvedModel;
}

export interface AiService {
  chat<T = unknown>(request: AiChatRequest): Promise<AiChatResult<T>>;
  resolveModel(request: Pick<AiChatRequest, "model" | "role">): ResolvedModelReference;
  readonly providers: ReadonlyMap<string, AiProvider>;
  listModels(): ResolvedModel[];
}

export function createAiService(options: AiServiceOptions): AiService {
  const resolveApiKey = options.resolveApiKey ?? ((envName: string) => process.env[envName]);

  const providers = new Map<string, OpenAiCompatibleProvider>();
  const modelsById = new Map<string, ResolvedModel>();
  const providerNames = new Map<string, string>();
  const modelsByProvider = new Map<string, OpenAiModelSettings[]>();

  for (const rawProvider of options.config.providers) {
    const provider = aiProviderSchema.parse(rawProvider);
    providerNames.set(provider.id, provider.name);
    modelsByProvider.set(provider.id, []);
  }

  for (const rawModel of options.config.models) {
    const model = aiModelSchema.parse(rawModel);
    if (!modelsByProvider.has(model.providerId)) {
      throw new ValidationError(`Model "${model.id}" references unknown provider "${model.providerId}"`);
    }
    modelsByProvider.get(model.providerId)!.push(model);
    modelsById.set(model.id, {
      id: model.id,
      modelId: model.modelId,
      providerId: model.providerId,
      roles: model.roles,
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      temperature: model.temperature,
      capabilities: model.capabilities,
    });
  }

  for (const [providerId, providerModels] of modelsByProvider) {
    const rawProvider = options.config.providers.find((provider) => provider.id === providerId);
    if (rawProvider === undefined) continue; // defensive; map was built from the same config
    const provider = aiProviderSchema.parse(rawProvider);
    providers.set(
      providerId,
      new OpenAiCompatibleProvider({
        provider,
        models: providerModels,
        defaultRoles: options.config.defaultRoles,
        apiKey: provider.apiKeyEnv !== undefined ? resolveApiKey(provider.apiKeyEnv) : undefined,
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        ...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
        ...(options.backoff !== undefined ? { backoff: options.backoff } : {}),
        ...(options.onCall !== undefined ? { onCall: options.onCall } : {}),
        ...(options.logger !== undefined ? { logger: options.logger } : {}),
      }),
    );
  }

  function resolveModel(request: Pick<AiChatRequest, "model" | "role">): ResolvedModelReference {
    const build = (model: ResolvedModel): ResolvedModelReference => ({
      providerId: model.providerId,
      providerName: providerNames.get(model.providerId) ?? model.providerId,
      model,
    });

    if (request.model !== undefined) {
      const model = modelsById.get(request.model);
      if (model === undefined) throw new ValidationError(`Unknown model "${request.model}"`);
      return build(model);
    }
    if (request.role !== undefined) {
      const reference = options.config.defaultRoles[request.role];
      if (reference !== undefined) {
        const model = modelsById.get(reference);
        if (model === undefined) throw new ValidationError(`Default role model "${reference}" is unknown`);
        return build(model);
      }
      const candidate = [...modelsById.values()].find((model) => model.roles.includes(request.role!));
      if (candidate !== undefined) return build(candidate);
    }
    throw new ValidationError(
      `Cannot resolve a model${request.role !== undefined ? ` for role "${request.role}"` : ""}: configure ai.models and ai.defaultRoles`,
    );
  }

  return {
    async chat<T = unknown>(request: AiChatRequest): Promise<AiChatResult<T>> {
      const reference = resolveModel(request);
      const provider = providers.get(reference.providerId);
      if (provider === undefined) {
        throw new ValidationError(`Provider "${reference.providerId}" is not configured`);
      }
      // Pin the resolved logical model so provider-side resolution is trivial.
      return provider.chat<T>({ ...request, model: reference.model.id });
    },
    resolveModel,
    providers,
    listModels() {
      return [...modelsById.values()];
    },
  };
}