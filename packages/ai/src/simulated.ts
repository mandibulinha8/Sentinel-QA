import { ProviderError, nowIso, sanitizeString } from "@sentinelqa/core";
import { AiCancelledError } from "./errors.js";
import type { AiCallMetrics, AiChatRequest, AiChatResult, AiProvider, ToolCallRequest } from "./types.js";

/**
 * Deterministic simulated provider (ADR-0004): declarative scripts, no
 * randomness, no network. Same interface and metrics shape as the real
 * providers, so orchestrators and contract tests run identically in CI.
 *
 * Script semantics: entries form a queue. Each chat() consumes the first
 * entry (from the current cursor) whose `match` accepts the request; entries
 * that do not match are skipped without being consumed. Set `repeat: true`
 * (or use a dynamic `response` function) for repeating behavior.
 */

export interface SimulatedResponseSpec {
  content?: string | null;
  toolCalls?: Array<{ id?: string; name: string; arguments: unknown }>;
  usage?: { promptTokens?: number; completionTokens?: number };
  /** Simulated latency honored through the injectable sleep (default: none). */
  latencyMs?: number;
  /** When set, this call throws a provider error (entry is consumed). */
  failWith?: { message?: string };
}

export interface SimulatedScriptEntry {
  match?: {
    task?: string;
    role?: string;
    model?: string;
    contentIncludes?: string;
  };
  response?: SimulatedResponseSpec | ((request: AiChatRequest, callIndex: number) => SimulatedResponseSpec);
  /** Keep serving this entry after it matches (for repeating behavior). */
  repeat?: boolean;
}

export interface SimulatedProviderOptions {
  id?: string;
  sleep?: (ms: number) => Promise<void>;
  onCall?: (metrics: AiCallMetrics) => void;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Aborted check isolated so TypeScript does not narrow across awaits. */
function isAborted(request: AiChatRequest): boolean {
  return request.signal?.aborted === true;
}

export class SimulatedProvider implements AiProvider {
  readonly id: string;
  readonly kind = "simulated";

  /** Every request received (assertions in tests). */
  readonly calls: AiChatRequest[] = [];

  #cursor = 0;
  readonly #script: SimulatedScriptEntry[];
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #onCall: ((metrics: AiCallMetrics) => void) | undefined;

  constructor(script: SimulatedScriptEntry[], options: SimulatedProviderOptions = {}) {
    this.id = options.id ?? "simulated";
    this.#script = script;
    this.#sleep = options.sleep ?? defaultSleep;
    this.#onCall = options.onCall;
  }

  async chat<T = unknown>(request: AiChatRequest): Promise<AiChatResult<T>> {
    const callIndex = this.calls.length;
    this.calls.push(request);
    const startedAt = nowIso();
    const startedMs = Date.now();

    const emit = (status: AiCallMetrics["status"], error?: unknown, usage?: SimulatedResponseSpec["usage"]): void => {
      this.#onCall?.({
        correlationId: request.correlationId ?? null,
        jobId: request.jobId ?? null,
        task: request.task,
        role: request.role ?? null,
        providerId: this.id,
        modelId: request.model ?? request.role ?? "simulated",
        mode: request.structured !== undefined ? "structured" : request.tools !== undefined && request.tools.length > 0 ? "tools" : "text",
        status,
        attempts: 1,
        // Reported usage keeps the AI Activity metrics consistent between
        // simulated and real providers (token accounting in CI).
        promptTokens: usage?.promptTokens ?? null,
        completionTokens: usage?.completionTokens ?? null,
        startedAt,
        finishedAt: nowIso(),
        latencyMs: Date.now() - startedMs,
        error: error === undefined ? null : sanitizeString(error instanceof Error ? error.message : String(error)),
      });
    };

    try {
      if (isAborted(request)) {
        throw new AiCancelledError("Simulated call cancelled before start", { correlationId: request.correlationId });
      }

      const entry = this.#consumeEntry(request);
      const spec =
        typeof entry.response === "function" ? entry.response(request, callIndex) : (entry.response ?? {});

      if (spec.latencyMs !== undefined && spec.latencyMs > 0) {
        await this.#sleep(spec.latencyMs);
      }
      if (isAborted(request)) {
        throw new AiCancelledError("Simulated call cancelled", { correlationId: request.correlationId });
      }
      if (spec.failWith !== undefined) {
        throw new ProviderError(spec.failWith.message ?? "Simulated provider failure", {
          correlationId: request.correlationId,
        });
      }

      const toolCalls: ToolCallRequest[] = (spec.toolCalls ?? []).map((call, index) => ({
        id: call.id ?? `sim_call_${callIndex}_${index}`,
        name: call.name,
        arguments: JSON.stringify(call.arguments),
      }));

      let data: T | null = null;
      let content = spec.content ?? null;
      if (request.structured !== undefined) {
        // The simulated response must satisfy the requested schema, exactly
        // like a real provider's output would be validated.
        if (content === null) {
          throw new ProviderError("Simulated structured response has no content", { correlationId: request.correlationId });
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(content);
        } catch (error) {
          throw new ProviderError(`Simulated structured response is not valid JSON: ${error instanceof Error ? error.message : String(error)}`, {
            correlationId: request.correlationId,
          });
        }
        const validation = request.structured.zod.safeParse(parsed);
        if (!validation.success) {
          throw new ProviderError(
            `Simulated structured response failed schema validation: ${validation.error.issues
              .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
              .join("; ")}`,
            { correlationId: request.correlationId },
          );
        }
        data = validation.data as T;
      }

      emit("ok", undefined, spec.usage);
      return {
        content,
        data,
        toolCalls,
        finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
        usage: {
          promptTokens: spec.usage?.promptTokens ?? null,
          completionTokens: spec.usage?.completionTokens ?? null,
        },
        // Simulated providers have no native structured modes; the label
        // mirrors the degraded strategy real providers would use.
        strategy: request.structured !== undefined ? "prompt_extraction" : "text",
        attempts: 1,
      };
    } catch (error) {
      emit(error instanceof AiCancelledError ? "cancelled" : "error", error);
      throw error;
    }
  }

  #consumeEntry(request: AiChatRequest): SimulatedScriptEntry {
    for (let index = this.#cursor; index < this.#script.length; index++) {
      const entry = this.#script[index]!;
      if (this.#matches(entry, request)) {
        // Queue semantics: a matching entry is consumed unless it repeats.
        this.#cursor = entry.repeat === true ? index : index + 1;
        return entry;
      }
    }
    throw new ProviderError(
      `SimulatedProvider: no scripted response left for task "${request.task}"` +
        (request.role !== undefined ? ` role "${request.role}"` : "") +
        (request.model !== undefined ? ` model "${request.model}"` : ""),
      { correlationId: request.correlationId },
    );
  }

  #matches(entry: SimulatedScriptEntry, request: AiChatRequest): boolean {
    const match = entry.match;
    if (match === undefined) return true;
    if (match.task !== undefined && match.task !== request.task) return false;
    if (match.role !== undefined && match.role !== request.role) return false;
    if (match.model !== undefined && match.model !== request.model) return false;
    if (match.contentIncludes !== undefined) {
      const haystack = request.messages.map((message) => message.content).join("\n");
      if (!haystack.includes(match.contentIncludes)) return false;
    }
    return true;
  }
}