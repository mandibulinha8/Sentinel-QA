/**
 * Typed, stable-coded errors shared across all packages.
 *
 * Every error carries a machine-readable `code` so callers (and the API layer)
 * can react without parsing messages. `details` carries structured context
 * (already sanitized by convention before logging).
 */

export const ERROR_CODES = {
  VALIDATION_ERROR: "VALIDATION_ERROR",
  CONFIG_INVALID: "CONFIG_INVALID",
  NOT_FOUND: "NOT_FOUND",
  CONFLICT: "CONFLICT",
  AMBIGUOUS_ELEMENT: "AMBIGUOUS_ELEMENT",
  ACTION_FORBIDDEN: "ACTION_FORBIDDEN",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  JOB_STATE_INVALID: "JOB_STATE_INVALID",
  PROVIDER_ERROR: "PROVIDER_ERROR",
  DECRYPT_FAILED: "DECRYPT_FAILED",
  TIMEOUT: "TIMEOUT",
  INTERNAL: "INTERNAL",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES] | (string & {});

export interface SentinelErrorOptions {
  /** Structured, JSON-serializable context. Must be sanitized before logging. */
  details?: unknown;
  /** Correlation id of the task that produced the error, when applicable. */
  correlationId?: string;
  cause?: unknown;
}

export class SentinelError extends Error {
  readonly code: ErrorCode;
  readonly details: unknown;
  readonly correlationId: string | undefined;

  constructor(code: ErrorCode, message: string, options: SentinelErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = new.target.name;
    this.code = code;
    this.details = options.details;
    this.correlationId = options.correlationId;
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.details !== undefined ? { details: this.details } : {}),
      ...(this.correlationId !== undefined ? { correlationId: this.correlationId } : {}),
    };
  }
}

export class ValidationError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.VALIDATION_ERROR, message, options);
  }
}

export class ConfigError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.CONFIG_INVALID, message, options);
  }
}

export class NotFoundError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.NOT_FOUND, message, options);
  }
}

export class ConflictError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.CONFLICT, message, options);
  }
}

export class AmbiguousElementError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.AMBIGUOUS_ELEMENT, message, options);
  }
}

export class ForbiddenActionError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.ACTION_FORBIDDEN, message, options);
  }
}

export class BudgetExceededError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.BUDGET_EXCEEDED, message, options);
  }
}

export class DecryptError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.DECRYPT_FAILED, message, options);
  }
}

export class ProviderError extends SentinelError {
  constructor(message: string, options?: SentinelErrorOptions) {
    super(ERROR_CODES.PROVIDER_ERROR, message, options);
  }
}

export function isSentinelError(value: unknown): value is SentinelError {
  return value instanceof SentinelError;
}

/** Normalizes an unknown thrown value into a plain, loggable object. */
export function toErrorInfo(value: unknown): { name: string; message: string; code?: string } {
  if (isSentinelError(value)) {
    return { name: value.name, message: value.message, code: value.code };
  }
  if (value instanceof Error) {
    return { name: value.name, message: value.message };
  }
  return { name: "UnknownError", message: String(value) };
}