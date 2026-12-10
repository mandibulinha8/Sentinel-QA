import { describe, expect, it } from "vitest";
import {
  CIRCULAR,
  isSecretKey,
  REDACTED,
  sanitizeString,
  sanitizeValue,
} from "./sanitize.js";

describe("isSecretKey", () => {
  it("detects secret-like keys in many casings", () => {
    for (const key of ["password", "Password", "USER_PASSWORD", "user-password", "apiKey", "api_key", "clientSecret", "authorization", "Authorization", "bearerToken", "private_key", "accessKey", "dbCredentials"]) {
      expect(isSecretKey(key), key).toBe(true);
    }
  });

  it("detects exact token-like keys but keeps metric keys", () => {
    expect(isSecretKey("token")).toBe(true);
    expect(isSecretKey("accessToken")).toBe(true);
    expect(isSecretKey("refresh_token")).toBe(true);
    expect(isSecretKey("cookie")).toBe(true);
    // Metrics must survive:
    expect(isSecretKey("tokens")).toBe(false);
    expect(isSecretKey("promptTokens")).toBe(false);
    expect(isSecretKey("completionTokens")).toBe(false);
    expect(isSecretKey("totalTokens")).toBe(false);
  });
});

describe("sanitizeString", () => {
  it("redacts bearer tokens", () => {
    expect(sanitizeString("Authorization: Bearer abcDEF123.xyz-tok_999 end")).toContain(REDACTED);
    expect(sanitizeString("Authorization: Bearer abcDEF123.xyz-tok_999 end")).not.toContain("abcDEF123");
  });

  it("redacts provider-shaped keys and JWTs", () => {
    expect(sanitizeString("key=sk-proj-0123456789abcdef")).not.toContain("sk-proj");
    const jwt = "eyJhbGciOiJIUzI1NiJ9." + "eyJzdWIiOiIxMjM0NTY3ODkwIn0." + "dQjZxy1lGq0zPcbM0eXq7TqK8Yv1aZz2X9wYbCfDeSg";
    expect(sanitizeString(jwt)).toBe(REDACTED);
    expect(sanitizeString("ghp_" + "a".repeat(30))).not.toContain("ghp_");
  });

  it("leaves normal text untouched", () => {
    expect(sanitizeString("click the Confirm order button on /checkout")).toBe(
      "click the Confirm order button on /checkout",
    );
  });
});

describe("sanitizeValue", () => {
  it("redacts values of secret keys recursively, including inside arrays", () => {
    const input = {
      user: "bob",
      password: "hunter2",
      nested: { apiKey: "sk-should-not-appear", count: 3 },
      list: [{ token: "abc123token", ok: true }, { secret: "x" }],
    };
    const output = sanitizeValue(input) as Record<string, unknown>;
    expect(output.user).toBe("bob");
    expect(output.password).toBe(REDACTED);
    expect(output.nested).toEqual({ apiKey: REDACTED, count: 3 });
    expect(output.list).toEqual([{ token: REDACTED, ok: true }, { secret: REDACTED }]);
  });

  it("keeps token metrics but redacts token credentials", () => {
    const output = sanitizeValue({ usage: { tokens: 120, promptTokens: 100 }, accessToken: "t-xyz" }) as {
      usage: Record<string, number>;
      accessToken: string;
    };
    expect(output.usage.tokens).toBe(120);
    expect(output.usage.promptTokens).toBe(100);
    expect(output.accessToken).toBe(REDACTED);
  });

  it("passes primitives through, sanitizing strings", () => {
    expect(sanitizeValue(42)).toBe(42);
    expect(sanitizeValue(true)).toBe(true);
    expect(sanitizeValue(null)).toBeNull();
    expect(sanitizeValue(undefined)).toBeUndefined();
    expect(sanitizeValue("Bearer secrettoken123456")).toBe(REDACTED);
  });

  it("normalizes Errors and Dates", () => {
    const error = new Error("failed with password=hunter2");
    const output = sanitizeValue({ error }) as { error: { name: string; message: string } };
    expect(output.error.name).toBe("Error");
    expect(output.error.message).toContain("failed with");

    const date = new Date("2026-01-02T03:04:05.678Z");
    expect((sanitizeValue({ date }) as { date: string }).date).toBe("2026-01-02T03:04:05.678Z");
  });

  it("handles circular references without throwing", () => {
    const cyclic: Record<string, unknown> = { name: "root" };
    cyclic.self = cyclic;
    const output = sanitizeValue(cyclic) as Record<string, unknown>;
    expect(output.name).toBe("root");
    expect(output.self).toBe(CIRCULAR);
  });

  it("respects maxDepth", () => {
    const deep = { a: { b: { c: { d: "value" } } } };
    const output = sanitizeValue(deep, { maxDepth: 2 }) as { a: { b: unknown } };
    expect(output.a.b).toBeDefined();
    expect(JSON.stringify(output)).toContain("MaxDepthExceeded");
  });

  it("returns deep copies (input untouched)", () => {
    const input = { password: "x", nested: { ok: 1 } };
    const output = sanitizeValue(input);
    expect(input.password).toBe("x");
    expect(output).not.toBe(input);
  });
});