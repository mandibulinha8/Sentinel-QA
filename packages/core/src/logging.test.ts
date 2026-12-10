import { describe, expect, it } from "vitest";
import { createLogger, getDefaultLogLevel, setDefaultLogLevel, withCorrelation, type LogSink } from "./logging.js";

class CaptureSink implements LogSink {
  readonly lines: string[] = [];
  write(chunk: string): void {
    this.lines.push(chunk);
  }
  get records(): Record<string, unknown>[] {
    return this.lines.map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

describe("createLogger", () => {
  it("writes JSON lines with level labels, logger name and ISO time", () => {
    const sink = new CaptureSink();
    const logger = createLogger({ name: "core", stream: sink });
    logger.info("hello");
    const record = sink.records[0]!;
    expect(record.level).toBe("info");
    expect(record.logger).toBe("core");
    expect(record.msg).toBe("hello");
    expect(String(record.time)).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("binds correlationId from options and from withCorrelation children", () => {
    const sink = new CaptureSink();
    const base = createLogger({ name: "explorer", stream: sink });
    const task = withCorrelation(base, "cor_test123");
    task.info("working");
    const record = sink.records[0]!;
    expect(record.correlationId).toBe("cor_test123");
    expect(record.logger).toBe("explorer");
  });

  it("honors per-logger level filtering", () => {
    const sink = new CaptureSink();
    const logger = createLogger({ name: "t", level: "warn", stream: sink });
    logger.debug("no");
    logger.info("no");
    logger.warn("yes");
    expect(sink.lines).toHaveLength(1);
    expect(sink.records[0]!.level).toBe("warn");
  });

  it("sanitizes object arguments (no secrets in output)", () => {
    const sink = new CaptureSink();
    const logger = createLogger({ name: "t", stream: sink });
    logger.info({ user: "bob", password: "hunter2", headers: { authorization: "Bearer abcdefgh12345678" } });
    const raw = sink.lines[0]!;
    expect(raw).not.toContain("hunter2");
    expect(raw).not.toContain("abcdefgh12345678");
    const record = JSON.parse(raw) as Record<string, any>;
    expect(record.password).toBe("[redacted]");
    expect(record.user).toBe("bob");
  });

  it("uses the global default level and allows changing it", () => {
    const previous = getDefaultLogLevel();
    try {
      setDefaultLogLevel("error");
      const sink = new CaptureSink();
      const logger = createLogger({ name: "t", stream: sink });
      logger.info("dropped");
      logger.error("kept");
      expect(sink.lines).toHaveLength(1);
    } finally {
      setDefaultLogLevel(previous);
    }
  });
});