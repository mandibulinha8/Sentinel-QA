import {
  ProviderError,
  ValidationError,
  nowIso,
  sanitizeString,
  type SentinelLogger,
} from "@sentinelqa/core";
import type { AiProviderConfig } from "@sentinelqa/config";
import { isRetryableNetworkError, isTransientStatus, retryDelayMs, type BackoffOptions } from "./backoff.js";
import { AiCancelledError, AiCapabilityError, AiTimeoutError, StructuredOutputError } from "./errors.js";
import { Semaphore } from "./semaphore.js";
import type {
  AiCallMetrics,
  AiChatRequest,
  AiChatResult,
  AiProvider,
  AiRole,
  ChatMessage,
  ResolvedModel,
  StructuredStrategy,
  ToolCallRequest,
} from "./types.js";
import { z } from "zod";

/**
 * OpenAI-compatible chat completions client (ADR-0004).
 *
 * Works with any /chat/completions endpoint (OpenAI, Ollama, vLLM, LM
 * Studio, proxies). Features: per-request timeout + cancellation, bounded
 * transient retries with backoff, per-provider concurrency, structured output
 * cascade (json_schema -> json_object -> strict prompt extraction) with Zod
 * validation and correction retries, tool call parsing, and per-call metrics.
 */

/** Subset of provider settings accepted by the client (defaults applied). */
export type OpenAiProviderSettings = Pick<AiProviderConfig, "id" | "baseUrl"> &
  Partial<Pick<AiProviderConfig, "name" | "apiKeyEnv" | "timeoutMs" | "maxRetries" | "concurrency">>;

export interface OpenAiModelSettings {
  id: string;
  modelId: string;
  roles: AiRole[];
  contextWindow?: number;
  maxOutputTokens?: number;
  temperature?: number;
  capabilities?: ResolvedModel["capabilities"];
}

export interface OpenAiProviderOptions {
  provider: OpenAiProviderSettings;
  models: OpenAiModelSettings[];
  /** role -> logical model id, for standalone role resolution. */
  defaultRoles?: Partial<Record<AiRole, string>>;
  /** Resolved API key (never persisted; never logged). */
  apiKey?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  backoff?: BackoffOptions;
  /** Validation retries per structured strategy (default 1). */
  structuredRetries?: number;
  /** Per-call metrics sink (persisted by the server layer). */
  onCall?: (metrics: AiCallMetrics) => void;
  logger?: SentinelLogger;
}

/** HTTP error carrying the status and a sanitized body excerpt. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly bodyExcerpt: string,
  ) {
    super(`AI provider returned HTTP ${status}: ${bodyExcerpt}`);
    this.name = "HttpError";
  }
}

interface HttpResult {
  content: string | null;
  toolCalls: ToolCallRequest[];
  finishReason: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

interface Counter {
  httpAttempts: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_CONCURRENCY = 2;

const JSON_OBJECT_SYSTEM_NOTE = "Respond with a single valid JSON object and nothing else.";

const PROMPT_EXTRACTION_INSTRUCTION = [
  "You must respond with ONLY a valid JSON object.",
  "No markdown, no code fences, no explanations, no trailing text.",
].join(" ");

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toResolvedModel(model: OpenAiModelSettings, providerId: string): ResolvedModel {
  return {
    id: model.id,
    modelId: model.modelId,
    providerId,
    roles: model.roles,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    temperature: model.temperature,
    capabilities: model.capabilities ?? { structuredOutput: "none", vision: false, toolCalling: false },
  };
}

export class OpenAiCompatibleProvider implements AiProvider {
  readonly id: string;
  readonly kind = "openai-compatible";

  readonly #settings: OpenAiProviderSettings;
  readonly #models: Map<string, ResolvedModel>;
  readonly #defaultRoles: Partial<Record<AiRole, string>>;
  readonly #apiKey: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #backoff: BackoffOptions;
  readonly #structuredRetries: number;
  readonly #onCall: ((metrics: AiCallMetrics) => void) | undefined;
  readonly #logger: SentinelLogger | undefined;
  readonly #semaphore: Semaphore;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;
  readonly #baseUrl: string;

  constructor(options: OpenAiProviderOptions) {
    this.#settings = options.provider;
    this.id = options.provider.id;
    this.#models = new Map(options.models.map((model) => [model.id, toResolvedModel(model, options.provider.id)]));
    this.#defaultRoles = options.defaultRoles ?? {};
    this.#apiKey = options.apiKey;
    this.#fetch = options.fetch ?? fetch;
    this.#sleep = options.sleep ?? defaultSleep;
    this.#backoff = options.backoff ?? {};
    this.#structuredRetries = options.structuredRetries ?? 1;
    this.#onCall = options.onCall;
    this.#logger = options.logger;
    this.#timeoutMs = options.provider.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#maxRetries = options.provider.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#semaphore = new Semaphore(options.provider.concurrency ?? DEFAULT_CONCURRENCY);
    const base = options.provider.baseUrl;
    this.#baseUrl = base.endsWith("/") ? base : `${base}/`;
    if (this.#models.size === 0) {
      throw new ValidationError(`AI provider "${this.id}" has no models configured`);
    }
  }

  get models(): ResolvedModel[] {
    return [...this.#models.values()];
  }

  async chat<T = unknown>(request: AiChatRequest): Promise<AiChatResult<T>> {
    const model = this.#resolveModel(request);
    return this.#semaphore.run(() => this.#chatWithModel<T>(model, request));
  }

  #resolveModel(request: AiChatRequest): ResolvedModel {
    if (request.model !== undefined) {
      const model = this.#models.get(request.model);
      if (model === undefined) {
        throw new ValidationError(`Unknown model "${request.model}" for provider "${this.id}"`);
      }
      return model;
    }
    if (request.role !== undefined) {
      const reference = this.#defaultRoles[request.role];
      if (reference !== undefined) {
        const model = this.#models.get(reference);
        if (model === undefined) {
          throw new ValidationError(`Default role model "${reference}" for role "${request.role}" is not served by provider "${this.id}"`);
        }
        return model;
      }
      const byRole = [...this.#models.values()].find((candidate) => candidate.roles.includes(request.role!));
      if (byRole !== undefined) return byRole;
    }
    // Single-model providers are unambiguous: default to their only model.
    if (this.#models.size === 1) {
      return [...this.#models.values()][0]!;
    }
    throw new ValidationError(
      `Cannot resolve a model for the request (task "${request.task}"): provide model or role${request.role !== undefined ? ` "${request.role}"` : ""}`,
    );
  }

  async #chatWithModel<T>(model: ResolvedModel, request: AiChatRequest): Promise<AiChatResult<T>> {
    if (request.tools !== undefined && request.tools.length > 0 && !model.capabilities.toolCalling) {
      throw new AiCapabilityError(
        `Model "${model.id}" does not support tool calling (requested by task "${request.task}")`,
        { correlationId: request.correlationId },
      );
    }

    const startedAt = nowIso();
    const startedMs = Date.now();
    const counter: Counter = { httpAttempts: 0 };
    let promptTokens: number | null = null;
    let completionTokens: number | null = null;
    let mode: AiCallMetrics["mode"] = "text";
    let strategyUsed: StructuredStrategy = "text";

    const accumulate = (prompt: number | null, completion: number | null): void => {
      if (prompt !== null) promptTokens = (promptTokens ?? 0) + prompt;
      if (completion !== null) completionTokens = (completionTokens ?? 0) + completion;
    };

    const emit = (status: AiCallMetrics["status"], error?: unknown, metadata?: unknown): void => {
      this.#onCall?.({
        correlationId: request.correlationId ?? null,
        jobId: request.jobId ?? null,
        task: request.task,
        role: request.role ?? null,
        providerId: this.id,
        modelId: model.id,
        mode,
        status,
        attempts: counter.httpAttempts,
        promptTokens,
        completionTokens,
        latencyMs: Date.now() - startedMs,
        startedAt,
        finishedAt: nowIso(),
        error: error === undefined ? null : sanitizeString(error instanceof Error ? error.message : String(error)),
        metadata,
      });
    };

    try {
      if (request.signal?.aborted === true) {
        throw new AiCancelledError("AI call cancelled before start", { correlationId: request.correlationId });
      }

      if (request.structured !== undefined) {
        mode = "structured";
        const result = await this.#structuredChat<T>(model, request, counter, accumulate);
        strategyUsed = result.strategy;
        emit("ok", undefined, { strategy: result.strategy, strategiesTried: result.strategiesTried });
        return { ...result.chat, strategy: result.strategy, attempts: counter.httpAttempts };
      }

      if (request.tools !== undefined && request.tools.length > 0) mode = "tools";
      const { result, httpAttempts } = await this.#fetchWithRetries(model, request, "text", request.messages, counter);
      accumulate(result.promptTokens, result.completionTokens);
      emit("ok");
      return {
        content: result.content,
        data: null,
        toolCalls: result.toolCalls,
        finishReason: result.finishReason,
        usage: { promptTokens: result.promptTokens, completionTokens: result.completionTokens },
        strategy: "text",
        attempts: httpAttempts,
      };
    } catch (error) {
      const status: AiCallMetrics["status"] =
        error instanceof AiCancelledError ? "cancelled" : "error";
      emit(status, error, { strategy: strategyUsed });
      throw error;
    }
  }

  /** Structured output cascade with per-strategy validation retries. */
  async #structuredChat<T>(
    model: ResolvedModel,
    request: AiChatRequest,
    counter: Counter,
    accumulateUsage: (prompt: number | null, completion: number | null) => void,
  ): Promise<{
    chat: Omit<AiChatResult<T>, "strategy" | "attempts">;
    strategy: StructuredStrategy;
    strategiesTried: StructuredStrategy[];
  }> {
    const structured = request.structured!;
    const cascade = this.#strategyCascade(model, structured);
    const strategiesTried: StructuredStrategy[] = [];
    const failureNotes: string[] = [];

    for (const strategy of cascade) {
      if (request.signal?.aborted === true) {
        throw new AiCancelledError("AI call cancelled between structured strategies", { correlationId: request.correlationId });
      }
      strategiesTried.push(strategy);

      let previousContent: string | null = null;
      for (let validationAttempt = 0; validationAttempt <= this.#structuredRetries; validationAttempt++) {
        const messages = this.#buildMessages(request, strategy, previousContent);
        const { result } = await this.#fetchWithRetries(model, request, strategy, messages, counter);
        accumulateUsage(result.promptTokens, result.completionTokens);
        previousContent = result.content;

        const parsed = extractJson(result.content, strategy);
        if (parsed !== undefined) {
          const validation = structured.zod.safeParse(parsed);
          if (validation.success) {
            return {
              chat: {
                content: result.content,
                data: validation.data as T,
                toolCalls: [],
                finishReason: result.finishReason,
                usage: { promptTokens: result.promptTokens, completionTokens: result.completionTokens },
              },
              strategy,
              strategiesTried,
            };
          }
          failureNotes.push(
            `${strategy} attempt ${validationAttempt + 1}: ${validation.error.issues
              .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
              .join("; ")}`,
          );
        } else {
          failureNotes.push(`${strategy} attempt ${validationAttempt + 1}: response was not valid JSON`);
        }
      }
      failureNotes.push(`${strategy}: exhausted ${this.#structuredRetries + 1} validation attempt(s)`);
    }

    throw new StructuredOutputError(
      `Structured output failed for task "${request.task}" after trying ${strategiesTried.join(" -> ")}: ${failureNotes.join(" | ")}`,
      { correlationId: request.correlationId },
    );
  }

  /** Cascade order based on the model's declared capabilities (never assumes). */
  #strategyCascade(model: ResolvedModel, structured: NonNullable<AiChatRequest["structured"]>): StructuredStrategy[] {
    const full: StructuredStrategy[] = ["json_schema", "json_object", "prompt_extraction"];
    const capability = model.capabilities.structuredOutput;
    if (capability === "json_schema") return full;
    if (capability === "json_object") return full.slice(1);
    return ["prompt_extraction"];
  }

  #buildMessages(request: AiChatRequest, strategy: StructuredStrategy, previousContent: string | null): ChatMessage[] {
    const messages: ChatMessage[] = [...request.messages];
    if (strategy === "json_object") {
      messages.unshift({ role: "system", content: JSON_OBJECT_SYSTEM_NOTE });
    } else if (strategy === "prompt_extraction") {
      let schemaHint = "";
      if (request.structured?.jsonSchema !== undefined) {
        schemaHint = ` Target schema: ${JSON.stringify(request.structured.jsonSchema)}.`;
      }
      messages.unshift({ role: "system", content: `${PROMPT_EXTRACTION_INSTRUCTION}${schemaHint}` });
    }
    if (previousContent !== null) {
      messages.push({ role: "assistant", content: previousContent });
      messages.push({
        role: "user",
        content: "That response was not valid. Respond again with ONLY a valid JSON object matching the required schema.",
      });
    }
    return messages;
  }

  /** One HTTP attempt chain with bounded transient retries + backoff. */
  async #fetchWithRetries(
    model: ResolvedModel,
    request: AiChatRequest,
    strategy: StructuredStrategy,
    messages: ChatMessage[],
    counter: Counter,
  ): Promise<{ result: HttpResult; httpAttempts: number }> {
    let lastError: unknown;
    const attemptsBefore = counter.httpAttempts;
    for (let attempt = 0; attempt <= this.#maxRetries; attempt++) {
      if (request.signal?.aborted === true) {
        throw new AiCancelledError("AI call cancelled", { correlationId: request.correlationId });
      }
      try {
        const result = await this.#singleHttpCall(model, request, strategy, messages, counter);
        return { result, httpAttempts: counter.httpAttempts - attemptsBefore };
      } catch (error) {
        if (error instanceof AiCancelledError || error instanceof AiTimeoutError) throw error;
        const retryable =
          (error instanceof HttpError && isTransientStatus(error.status)) || isRetryableNetworkError(error);
        if (!retryable) throw error;
        lastError = error;
        if (attempt < this.#maxRetries) {
          const delay = retryDelayMs(attempt, this.#backoff);
          this.#logger?.warn(
            { task: request.task, model: model.id, attempt: attempt + 1, delayMs: delay, error: String(error) },
            "AI provider transient failure; retrying",
          );
          await this.#sleep(delay);
        }
      }
    }
    throw new ProviderError(
      `AI provider "${this.id}" failed after ${this.#maxRetries} retry(ies): ${
        lastError instanceof Error ? lastError.message : String(lastError)
      }`,
      { correlationId: request.correlationId, cause: lastError },
    );
  }

  async #singleHttpCall(
    model: ResolvedModel,
    request: AiChatRequest,
    strategy: StructuredStrategy,
    messages: ChatMessage[],
    counter: Counter,
  ): Promise<HttpResult> {
    counter.httpAttempts += 1;

    const url = new URL("chat/completions", this.#baseUrl).toString();
    const body: Record<string, unknown> = {
      model: model.modelId,
      messages: messages.map((message) => ({ role: message.role, content: message.content })),
    };
    const temperature = request.temperature ?? model.temperature;
    if (temperature !== undefined) body["temperature"] = temperature;
    const maxOutputTokens = request.maxOutputTokens ?? model.maxOutputTokens;
    if (maxOutputTokens !== undefined) body["max_tokens"] = maxOutputTokens;

    if (strategy === "json_schema") {
      const jsonSchema = request.structured?.jsonSchema ?? tryToJsonSchema(request.structured?.zod);
      if (jsonSchema === undefined) {
        // Cannot express the schema natively: degrade for this attempt.
        body["response_format"] = { type: "json_object" };
      } else {
        body["response_format"] = {
          type: "json_schema",
          json_schema: {
            name: request.structured?.name ?? "sentinelqa_output",
            schema: jsonSchema,
            strict: true,
          },
        };
      }
    } else if (strategy === "json_object") {
      body["response_format"] = { type: "json_object" };
    }

    if (request.tools !== undefined && request.tools.length > 0) {
      body["tools"] = request.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tryToJsonSchema(tool.parameters),
        },
      }));
      body["tool_choice"] = "auto";
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    const onExternalAbort = (): void => controller.abort();
    request.signal?.addEventListener("abort", onExternalAbort, { once: true });

    const headers: Record<string, string> = { "content-type": "application/json" };
    if (this.#apiKey !== undefined && this.#apiKey !== "") {
      headers["authorization"] = `Bearer ${this.#apiKey}`;
    }

    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      if (request.signal?.aborted === true) {
        throw new AiCancelledError("AI call cancelled by caller", { correlationId: request.correlationId });
      }
      if (timedOut) {
        throw new AiTimeoutError(`AI call timed out after ${this.#timeoutMs}ms`, { correlationId: request.correlationId });
      }
      throw error;
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onExternalAbort);
    }

    if (!response.ok) {
      const excerpt = sanitizeString((await safeText(response)).slice(0, 500));
      throw new HttpError(response.status, excerpt);
    }

    const document = (await response.json()) as Record<string, unknown>;
    return parseChatCompletion(document, request.correlationId);
  }
}

// ---------------------------------------------------------------------------
// Response parsing helpers
// ---------------------------------------------------------------------------

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    return "";
  }
}

function parseChatCompletion(document: Record<string, unknown>, correlationId?: string): HttpResult {
  const choices = document["choices"];
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ProviderError("AI provider returned a malformed response (no choices)", { correlationId });
  }
  const first = choices[0] as Record<string, unknown>;
  const message = first["message"] as Record<string, unknown> | undefined;
  if (message === undefined) {
    throw new ProviderError("AI provider returned a malformed response (no message)", { correlationId });
  }

  const content = typeof message["content"] === "string" ? (message["content"] as string) : null;
  const toolCalls: ToolCallRequest[] = [];
  const rawToolCalls = message["tool_calls"];
  if (Array.isArray(rawToolCalls)) {
    for (const raw of rawToolCalls) {
      const call = raw as Record<string, unknown>;
      const fn = call["function"] as Record<string, unknown> | undefined;
      if (fn === undefined) continue;
      toolCalls.push({
        id: typeof call["id"] === "string" ? (call["id"] as string) : "",
        name: typeof fn["name"] === "string" ? (fn["name"] as string) : "",
        arguments: typeof fn["arguments"] === "string" ? (fn["arguments"] as string) : "",
      });
    }
  }

  const usage = document["usage"] as Record<string, unknown> | undefined;
  const promptTokens = usage !== undefined && typeof usage["prompt_tokens"] === "number" ? (usage["prompt_tokens"] as number) : null;
  const completionTokens =
    usage !== undefined && typeof usage["completion_tokens"] === "number" ? (usage["completion_tokens"] as number) : null;

  return {
    content,
    toolCalls,
    finishReason: typeof first["finish_reason"] === "string" ? (first["finish_reason"] as string) : null,
    promptTokens,
    completionTokens,
  };
}

/** Best-effort JSON from a model response; undefined when nothing parseable. */
export function extractJson(content: string | null, strategy: StructuredStrategy): unknown {
  if (content === null) return undefined;
  const trimmed = content.trim();
  if (trimmed === "") return undefined;

  // Strict parse first (json_schema / json_object modes should produce raw JSON).
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to extraction
  }

  // Fenced code block.
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced !== null) {
    try {
      return JSON.parse(fenced[1]!.trim());
    } catch {
      // fall through
    }
  }

  if (strategy === "prompt_extraction") {
    // Brute force: first { to last }.
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

function tryToJsonSchema(schema: unknown): Record<string, unknown> | undefined {
  try {
    return z.toJSONSchema(schema as z.ZodType) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}