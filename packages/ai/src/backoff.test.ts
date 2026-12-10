import { describe, expect, it } from "vitest";
import { isRetryableNetworkError, isTransientStatus, retryDelayMs } from "./backoff.js";

describe("retryDelayMs", () => {
  it("grows exponentially with defaults", () => {
    expect(retryDelayMs(0)).toBe(500);
    expect(retryDelayMs(1)).toBe(1000);
    expect(retryDelayMs(2)).toBe(2000);
    expect(retryDelayMs(3)).toBe(4000);
  });

  it("caps at maxMs", () => {
    expect(retryDelayMs(10, { maxMs: 3000 })).toBe(3000);
  });

  it("is deterministic without jitter", () => {
    expect(retryDelayMs(2)).toBe(retryDelayMs(2));
  });

  it("applies jitter within [50%, 100%] of the exponential value", () => {
    const random = () => 0; // lower bound
    expect(retryDelayMs(1, { jitter: true, random })).toBe(500); // 1000 * 0.5
    const randomHigh = () => 1;
    expect(retryDelayMs(1, { jitter: true, random: randomHigh })).toBe(1000);
  });
});

describe("isTransientStatus", () => {
  it("classifies retryable statuses", () => {
    for (const status of [408, 425, 429, 500, 502, 503, 504]) {
      expect(isTransientStatus(status), String(status)).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 422, 200]) {
      expect(isTransientStatus(status), String(status)).toBe(false);
    }
  });
});

describe("isRetryableNetworkError", () => {
  it("detects connection-level failures", () => {
    expect(isRetryableNetworkError(Object.assign(new Error("x"), { code: "ECONNRESET" }))).toBe(true);
    expect(isRetryableNetworkError(new TypeError("fetch failed"))).toBe(true);
    expect(isRetryableNetworkError(new Error("wrapped", { cause: Object.assign(new Error("x"), { code: "EAI_AGAIN" }) }))).toBe(true);
  });

  it("ignores unrelated errors", () => {
    expect(isRetryableNetworkError(new Error("validation failed"))).toBe(false);
    expect(isRetryableNetworkError(null)).toBe(false);
    expect(isRetryableNetworkError("string")).toBe(false);
  });
});