import { ForbiddenActionError, SentinelError } from "@sentinelqa/core";

/** AI-layer error taxonomy (ADR-0004 / ADR-0007). */

export class AiCancelledError extends SentinelError {
  constructor(message = "AI call cancelled", options?: ConstructorParameters<typeof SentinelError>[2]) {
    super("AI_CANCELLED", message, options);
  }
}

export class AiTimeoutError extends SentinelError {
  constructor(message = "AI call timed out", options?: ConstructorParameters<typeof SentinelError>[2]) {
    super("TIMEOUT", message, options);
  }
}

export class AiCapabilityError extends SentinelError {
  constructor(message: string, options?: ConstructorParameters<typeof SentinelError>[2]) {
    super("AI_CAPABILITY", message, options);
  }
}

export class StructuredOutputError extends SentinelError {
  constructor(message: string, options?: ConstructorParameters<typeof SentinelError>[2]) {
    super("AI_STRUCTURED_OUTPUT", message, options);
  }
}

/**
 * A tool call outside the registered allowlist. Extends ForbiddenActionError
 * so generic action-forbidden handling also catches it (ADR-0007 #2).
 */
export class ToolNotAllowedError extends ForbiddenActionError {
  constructor(message: string, options?: ConstructorParameters<typeof ForbiddenActionError>[1]) {
    super(message, options);
  }
}