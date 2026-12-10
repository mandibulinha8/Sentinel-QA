import { ERROR_CODES, SentinelError, sanitizeString } from "@sentinelqa/core";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";

/** Maps SentinelQA error codes to HTTP status codes (ADR-0009 stable codes). */

const STATUS_BY_CODE: Record<string, number> = {
  [ERROR_CODES.VALIDATION_ERROR]: 400,
  [ERROR_CODES.CONFIG_INVALID]: 500,
  [ERROR_CODES.NOT_FOUND]: 404,
  [ERROR_CODES.CONFLICT]: 409,
  [ERROR_CODES.AMBIGUOUS_ELEMENT]: 409,
  [ERROR_CODES.ACTION_FORBIDDEN]: 403,
  [ERROR_CODES.BUDGET_EXCEEDED]: 422,
  [ERROR_CODES.JOB_STATE_INVALID]: 409,
  [ERROR_CODES.PROVIDER_ERROR]: 502,
  [ERROR_CODES.DECRYPT_FAILED]: 500,
  [ERROR_CODES.TIMEOUT]: 504,
  AI_CANCELLED: 400,
  AI_CAPABILITY: 422,
  AI_STRUCTURED_OUTPUT: 502,
  JOB_CANCELLED: 409,
};

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export function statusForError(error: unknown): number {
  if (error instanceof SentinelError) {
    return STATUS_BY_CODE[error.code] ?? 500;
  }
  return 500;
}

/** Fastify error handler: typed errors become structured JSON; everything else 400/500. */
export function errorHandler(error: FastifyError | Error, _request: FastifyRequest, reply: FastifyReply): void {
  if (error instanceof SentinelError) {
    const body: ApiErrorBody = {
      error: {
        code: error.code,
        message: sanitizeString(error.message),
        ...(error.details !== undefined ? { details: error.details } : {}),
      },
    };
    void reply.status(statusForError(error)).send(body);
    return;
  }
  const body: ApiErrorBody = {
    error: { code: "INTERNAL", message: sanitizeString(error.message) },
  };
  void reply.status(500).send(body);
}

/** A feature is not wired on this server instance (e.g. no job manager). */
export class ServiceUnavailableError extends SentinelError {
  constructor(message: string) {
    super("SERVICE_UNAVAILABLE", message);
  }
}

STATUS_BY_CODE["SERVICE_UNAVAILABLE"] = 501;