import { describe, expect, it } from "vitest";
import { newCorrelationId, newId, nowIso } from "./ids.js";

describe("newId", () => {
  it("produces ids with the requested prefix and 24-char body", () => {
    const id = newId("prj");
    expect(id).toMatch(/^prj_[0-9a-z]{24}$/);
    expect(id.split("_")[1]).toHaveLength(24);
  });

  it("uses the unbiased base32 alphabet (no i, l, o, u)", () => {
    for (let i = 0; i < 200; i++) {
      const body = newId("el").split("_")[1]!;
      expect(body).toMatch(/^[0-9a-hjkmnp-tv-z]{24}$/);
    }
  });

  it("generates unique ids", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      ids.add(newId("nd"));
    }
    expect(ids.size).toBe(2000);
  });

  it("accepts custom lowercase prefixes and rejects invalid ones", () => {
    expect(newId("suite2").startsWith("suite2_")).toBe(true);
    expect(() => newId("custom_prefix")).toThrow(/Invalid id prefix/);
    expect(() => newId("Invalid Prefix")).toThrow(/Invalid id prefix/);
    expect(() => newId("")).toThrow(/Invalid id prefix/);
  });
});

describe("newCorrelationId", () => {
  it("uses the cor_ prefix", () => {
    expect(newCorrelationId()).toMatch(/^cor_[0-9a-z]{24}$/);
  });
});

describe("nowIso", () => {
  it("returns a parseable ISO-8601 UTC timestamp", () => {
    const value = nowIso();
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Number.isNaN(Date.parse(value))).toBe(false);
  });
});