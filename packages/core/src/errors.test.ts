import { describe, expect, it } from "vitest";
import {
  ConflictError,
  DecryptError,
  isSentinelError,
  NotFoundError,
  SentinelError,
  toErrorInfo,
  ValidationError,
} from "./errors.js";

describe("SentinelError", () => {
  it("carries code, message, details and correlationId", () => {
    const error = new SentinelError("INTERNAL", "boom", {
      details: { step: 3 },
      correlationId: "cor_abc",
    });
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("INTERNAL");
    expect(error.message).toBe("boom");
    expect(error.details).toEqual({ step: 3 });
    expect(error.correlationId).toBe("cor_abc");
  });

  it("preserves the cause", () => {
    const cause = new Error("root");
    const error = new SentinelError("INTERNAL", "wrapped", { cause });
    expect(error.cause).toBe(cause);
  });

  it("serializes to a plain object without undefined fields", () => {
    const json = new SentinelError("NOT_FOUND", "missing").toJSON();
    expect(json).toEqual({ name: "SentinelError", code: "NOT_FOUND", message: "missing" });
    expect(Object.keys(json)).not.toContain("details");
    expect(Object.keys(json)).not.toContain("correlationId");
  });

  it("subclasses set their own name and code", () => {
    const validation = new ValidationError("bad input");
    expect(validation.name).toBe("ValidationError");
    expect(validation.code).toBe("VALIDATION_ERROR");

    expect(new NotFoundError("x").code).toBe("NOT_FOUND");
    expect(new ConflictError("x").code).toBe("CONFLICT");
    expect(new DecryptError("x").code).toBe("DECRYPT_FAILED");
  });
});

describe("helpers", () => {
  it("isSentinelError narrows correctly", () => {
    expect(isSentinelError(new ValidationError("x"))).toBe(true);
    expect(isSentinelError(new Error("x"))).toBe(false);
    expect(isSentinelError("x")).toBe(false);
    expect(isSentinelError(null)).toBe(false);
  });

  it("toErrorInfo normalizes unknown throws", () => {
    expect(toErrorInfo(new ValidationError("bad"))).toEqual({
      name: "ValidationError",
      message: "bad",
      code: "VALIDATION_ERROR",
    });
    expect(toErrorInfo(new Error("plain"))).toEqual({ name: "Error", message: "plain" });
    expect(toErrorInfo("string throw")).toEqual({
      name: "UnknownError",
      message: "string throw",
    });
  });
});