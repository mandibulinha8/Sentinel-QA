/**
 * Retry policy helpers (ADR-0004: "reintentos limitados con backoff").
 *
 * The delay computation is pure and deterministic given the random source,
 * so tests can inject a fixed generator.
 */

export interface BackoffOptions {
  /** Base delay in milliseconds (default 500). */
  baseMs?: number;
  /** Upper bound for a single delay (default 8000). */
  maxMs?: number;
  /** Add random jitter (default false: fully deterministic). */
  jitter?: boolean;
  /** Random source for jitter; injected in tests. */
  random?: () => number;
}

const DEFAULT_BASE_MS = 500;
const DEFAULT_MAX_MS = 8000;

/** Exponential delay for the given 0-based attempt number. */
export function retryDelayMs(attempt: number, options: BackoffOptions = {}): number {
  const base = options.baseMs ?? DEFAULT_BASE_MS;
  const max = options.maxMs ?? DEFAULT_MAX_MS;
  const exponential = Math.min(max, base * 2 ** Math.max(0, attempt));
  if (options.jitter !== true) return exponential;
  const random = options.random ?? Math.random;
  // Full jitter within [50%, 100%] of the exponential value.
  return Math.round(exponential * (0.5 + 0.5 * random()));
}

/** HTTP status codes worth retrying (rate limits and transient server errors). */
const TRANSIENT_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504]);

export function isTransientStatus(status: number): boolean {
  return TRANSIENT_STATUSES.has(status);
}

/**
 * Network-level failures worth retrying (connection resets, DNS hiccups...).
 * Timeouts and user cancellations are handled by the caller and are NOT
 * retryable here.
 */
const RETRYABLE_ERROR_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "EPIPE", "UND_ERR_SOCKET"]);

export function isRetryableNetworkError(error: unknown): boolean {
  if (error === null || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && RETRYABLE_ERROR_CODES.has(code)) return true;
  const message = (error as { message?: unknown }).message;
  // undici wraps connection failures as TypeError("fetch failed") with a cause.
  if (typeof message === "string" && message.toLowerCase().includes("fetch failed")) return true;
  const cause = (error as { cause?: unknown }).cause;
  if (cause !== undefined && cause !== error) return isRetryableNetworkError(cause);
  return false;
}