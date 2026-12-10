import { describe, expect, it } from "vitest";
import {
  candidateKey,
  locatedCandidateSchema,
  locatorCandidateSchema,
  parseCandidate,
} from "./candidates.js";

describe("locatorCandidateSchema", () => {
  it("parses every strategy", () => {
    const candidates = [
      { strategy: "testid", value: "login-submit" },
      { strategy: "testid", value: "x", idAttribute: "data-qa" },
      { strategy: "role", value: { role: "button", name: "Confirm order" } },
      { strategy: "role", value: { role: "textbox", namePattern: "^Email" } },
      { strategy: "label", value: { text: "Email address", exact: true } },
      { strategy: "id", value: "submit-button" },
      { strategy: "attribute", value: { attribute: "name", value: "email" } },
      { strategy: "css", value: "#checkout form button[type=submit]" },
      { strategy: "ai", value: { description: "the primary submit button" } },
    ];
    for (const candidate of candidates) {
      expect(locatorCandidateSchema.safeParse(candidate).success, JSON.stringify(candidate)).toBe(true);
    }
  });

  it("rejects unknown strategies and malformed values", () => {
    expect(locatorCandidateSchema.safeParse({ strategy: "vibes", value: "x" }).success).toBe(false);
    expect(locatorCandidateSchema.safeParse({ strategy: "testid", value: "" }).success).toBe(false);
    // A role without name is valid (e.g. getByRole("alert")).
    expect(locatorCandidateSchema.safeParse({ strategy: "role", value: { role: "button" } }).success).toBe(true);
    // But not both name and namePattern.
    expect(
      locatorCandidateSchema.safeParse({ strategy: "role", value: { role: "button", name: "a", namePattern: "b" } }).success,
    ).toBe(false);
  });

  it("defaults candidate meta through locatedCandidateSchema", () => {
    const located = locatedCandidateSchema.parse({ candidate: { strategy: "id", value: "x" } });
    expect(located.meta.rank).toBe(0);
    expect(located.meta.validatedAt).toBeUndefined();
  });

  it("parseCandidate throws on invalid input", () => {
    expect(() => parseCandidate({ strategy: "css" })).toThrow();
  });
});

describe("candidateKey", () => {
  it("is stable for equivalent candidates and differs across strategies", () => {
    expect(candidateKey({ strategy: "id", value: "x" })).toBe(candidateKey({ strategy: "id", value: "x" }));
    expect(candidateKey({ strategy: "id", value: "x" })).not.toBe(candidateKey({ strategy: "css", value: "x" }));
  });
});