import pino from "pino";
import { sanitizeValue } from "./sanitize.js";

/**
 * Structured logging (ADR-0009).
 *
 * - JSON lines with ISO timestamps and string level labels.
 * - Child loggers bind `logger` (package/module name) and `correlationId`.
 * - Every object argument is sanitized (secret redaction) before writing.
 * - The underlying stream is injectable for tests and JSONL export.
 */

export type LogLevel = "fatal" | "error" | "warn" | "info" | "debug" | "trace" | "silent";

/** Minimal sink compatible with pino's DestinationStream. */
export interface LogSink {
  write(chunk: string): void;
}

export interface CreateLoggerOptions {
  /** Logical name (package or module); bound as `logger` on every line. */
  name: string;
  /** Defaults to the global level (LOG_LEVEL env or "info"). */
  level?: LogLevel;
  /** Correlation id bound to every line of this logger and its children. */
  correlationId?: string;
  /** Custom sink; defaults to stdout. */
  stream?: LogSink;
  /** Extra static bindings. */
  bindings?: Record<string, unknown>;
}

export type SentinelLogger = ReturnType<typeof pino>;

const LEVELS: readonly LogLevel[] = ["fatal", "error", "warn", "info", "debug", "trace"];

function parseLevel(value: string | undefined): LogLevel | undefined {
  if (!value) return undefined;
  const normalized = value.toLowerCase();
  return LEVELS.includes(normalized as LogLevel) || normalized === "silent"
    ? (normalized as LogLevel)
    : undefined;
}

let defaultLevel: LogLevel = parseLevel(process.env["LOG_LEVEL"]) ?? "info";

export function setDefaultLogLevel(level: LogLevel): void {
  defaultLevel = level;
}

export function getDefaultLogLevel(): LogLevel {
  return defaultLevel;
}

export function createLogger(options: CreateLoggerOptions): SentinelLogger {
  const level = options.level ?? defaultLevel;
  const bindings: Record<string, unknown> = {
    ...(options.bindings ?? {}),
    logger: options.name,
    ...(options.correlationId !== undefined ? { correlationId: options.correlationId } : {}),
  };

  const instance = pino(
    {
      level,
      base: null,
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: {
        level: (label: string) => ({ level: label }),
      },
      hooks: {
        logMethod(args: unknown[], method: (...methodArgs: unknown[]) => void) {
          if (args.length > 0 && typeof args[0] === "object" && args[0] !== null) {
            args[0] = sanitizeValue(args[0]);
          }
          method.apply(this, args);
        },
      },
    },
    options.stream,
  );

  return instance.child(bindings);
}

/** Derives a logger bound to a correlation id (task-level tracing). */
export function withCorrelation(logger: SentinelLogger, correlationId: string): SentinelLogger {
  return logger.child({ correlationId });
}