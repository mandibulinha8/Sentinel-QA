/**
 * Secret sanitization (ADR-0007 / ADR-0009).
 *
 * Nothing that reaches a log sink or a persisted trace may contain API keys,
 * passwords, bearer tokens or other credentials. Two complementary layers:
 *
 * 1. Key-based redaction: object keys that look like secret material have
 *    their values replaced, regardless of content.
 * 2. Content-based redaction: well-known secret shapes embedded in free text
 *    (bearer tokens, sk-... keys, JWTs, provider tokens) are replaced.
 *
 * The sanitizer is deliberately conservative: over-redaction is acceptable,
 * leaking is not.
 */

export const REDACTED = "[redacted]";
export const CIRCULAR = "[Circular]";
export const MAX_DEPTH_MARKER = "[MaxDepthExceeded]";
export const FUNCTION_MARKER = "[function]";
export const BUFFER_MARKER = "[buffer]";

/**
 * Key substrings (after normalizing: lowercase, strip non-alphanumerics) that
 * mark a value as secret material. "token" is intentionally NOT a substring
 * pattern because metric fields like `tokens` / `promptTokens` must survive;
 * token-like keys are handled by the exact-match set below.
 */
const SECRET_KEY_SUBSTRINGS = [
  "password",
  "passwd",
  "secret",
  "apikey",
  "privatekey",
  "accesskey",
  "credential",
  "authorization",
  "bearer",
  "sessionkey",
];

/** Exact key names (normalized) that are secret material. */
const SECRET_KEY_EXACT = new Set([
  "pwd",
  "token",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "authtoken",
  "bearer",
  "cookie",
  "cookies",
  "setcookie",
  "masterkey",
  "secretkey",
  "signingkey",
]);

/** Patterns for secrets embedded in free text. */
const SECRET_STRING_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+[!-~]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{16,}\b/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, // JWT
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\bAI[0-9a-zA-Z_-]{32,}\b/g,
];

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Returns true when an object key indicates secret material. */
export function isSecretKey(key: string): boolean {
  const normalized = normalizeKey(key);
  if (SECRET_KEY_EXACT.has(normalized)) return true;
  return SECRET_KEY_SUBSTRINGS.some((pattern) => normalized.includes(pattern));
}

/** Replaces well-known secret shapes inside a free-text string. */
export function sanitizeString(input: string): string {
  let output = input;
  for (const pattern of SECRET_STRING_PATTERNS) {
    output = output.replace(pattern, REDACTED);
  }
  return output;
}

export interface SanitizeOptions {
  /** Maximum recursion depth for objects/arrays. Default: 8. */
  maxDepth?: number;
}

/**
 * Returns a deep, JSON-friendly copy of `value` with secrets redacted.
 * Handles cycles, Errors, Buffers, Maps, Sets and plain objects/arrays.
 * Non-serializable exotic values are replaced with markers rather than thrown.
 */
export function sanitizeValue<T>(value: T, options: SanitizeOptions = {}): T {
  const maxDepth = options.maxDepth ?? 8;
  return sanitizeInternal(value, maxDepth, new WeakSet()) as T;
}

function sanitizeInternal(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;

  const type = typeof value;
  if (type === "string") return sanitizeString(value as string);
  if (type === "function") return FUNCTION_MARKER;
  if (type !== "object") return value; // number, boolean, bigint, symbol

  const obj = value as object;
  if (seen.has(obj)) return CIRCULAR;
  seen.add(obj);

  if (depth <= 0) return MAX_DEPTH_MARKER;

  if (obj instanceof Error) {
    const result: Record<string, unknown> = {
      name: obj.name,
      message: sanitizeString(obj.message),
    };
    if (obj.cause !== undefined) {
      result.cause = sanitizeInternal(obj.cause, depth - 1, seen);
    }
    return result;
  }

  if (obj instanceof Date) return obj.toISOString();

  if (Buffer.isBuffer(obj)) return BUFFER_MARKER;

  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeInternal(item, depth - 1, seen));
  }

  if (obj instanceof Map) {
    const result: Record<string, unknown> = {};
    for (const [key, item] of obj) {
      const keyString = String(key);
      result[isSecretKey(keyString) ? keyString : keyString] = isSecretKey(keyString)
        ? REDACTED
        : sanitizeInternal(item, depth - 1, seen);
    }
    return result;
  }

  if (obj instanceof Set) {
    return [...obj].map((item) => sanitizeInternal(item, depth - 1, seen));
  }

  // Plain objects and class instances: sanitize own enumerable properties.
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(obj)) {
    result[key] = isSecretKey(key) ? REDACTED : sanitizeInternal(item, depth - 1, seen);
  }
  return result;
}