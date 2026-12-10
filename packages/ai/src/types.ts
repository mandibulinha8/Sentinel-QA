import type { z } from "zod";

/** Shared AI contracts (instructions §2, ADR-0004). */

export type AiRole = "reasoning" | "light" | "coding" | "vision";

export const AI_ROLES: readonly AiRole[] = ["reasoning", "light", "coding", "vision"];

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Tool result correlation (role "tool"). */
  toolCallId?: string;
  /** Tool name (role "tool"). */
  name?: string;
}

/** A typed tool registered by an orchestrator (ADR-0007 #2: allowlist only). */
export interface ToolDefinition<T = unknown> {
  name: string;
  description: string;
  /** Zod schema validating the model-provided arguments before execution. */
  parameters: z.ZodType<T>;
}

/** Raw tool call as emitted by a model (arguments are a JSON string). */
export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: string;
}

export interface StructuredOutputRequest {
  /** Zod schema used to validate the model output (always enforced). */
  zod: z.ZodType;
  /** Raw JSON Schema sent to providers with native json_schema support. */
  jsonSchema?: Record<string, unknown>;
  /** Schema name for providers with native json_schema support. */
  name?: string;
}

export interface AiChatRequest {
  /** Logical task name (persisted in ai_calls for traceability). */
  task: string;
  /** Model role; used to resolve the model when `model` is not given. */
  role?: AiRole;
  /** Logical model id; takes precedence over `role`. */
  model?: string;
  messages: ChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  correlationId?: string;
  jobId?: string;
  /** Cancellation signal (jobs cancel cooperatively through it). */
  signal?: AbortSignal;
  /** Tool allowlist; the model may only invoke these tools. */
  tools?: ToolDefinition[];
  /** Structured output request; validated with Zod regardless of strategy. */
  structured?: StructuredOutputRequest;
}

export type StructuredStrategy = "text" | "json_schema" | "json_object" | "prompt_extraction";

/**
 * Per-call metrics emitted by providers (persisted in ai_calls by the server
 * layer; structurally compatible with the db repository's NewAiCallRecord).
 */
export interface AiCallMetrics {
  correlationId?: string | null;
  jobId?: string | null;
  task: string;
  role?: string | null;
  providerId: string;
  modelId: string;
  mode: "text" | "structured" | "tools";
  status: "ok" | "error" | "cancelled" | "rejected";
  attempts?: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  latencyMs?: number | null;
  startedAt: string;
  finishedAt?: string | null;
  error?: string | null;
  metadata?: unknown;
}

export interface AiUsage {
  promptTokens: number | null;
  completionTokens: number | null;
}

export interface AiChatResult<T = unknown> {
  /** Raw model content (null when the model answered with tool calls only). */
  content: string | null;
  /** Zod-validated payload when `structured` was requested. */
  data: T | null;
  toolCalls: ToolCallRequest[];
  finishReason: string | null;
  usage: AiUsage;
  /** Structured output strategy that produced this result. */
  strategy: StructuredStrategy;
  /** Total HTTP attempts consumed (transient retries included). */
  attempts: number;
}

/** The single interface every provider implements (real and simulated). */
export interface AiProvider {
  readonly id: string;
  readonly kind: string;
  chat<T = unknown>(request: AiChatRequest): Promise<AiChatResult<T>>;
}

/** Resolved model reference used internally after role/id resolution. */
export interface ResolvedModel {
  /** Logical model id (config). */
  id: string;
  /** Provider API model identifier. */
  modelId: string;
  providerId: string;
  roles: AiRole[];
  contextWindow: number | undefined;
  maxOutputTokens: number | undefined;
  temperature: number | undefined;
  capabilities: {
    structuredOutput: "none" | "json_object" | "json_schema";
    vision: boolean;
    toolCalling: boolean;
  };
}