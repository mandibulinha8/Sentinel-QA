import { describe, expect, it } from "vitest";
import {
  isValidLogicalId,
  logicalIdSegments,
  logicalIdToIdentifier,
} from "./identify.js";

describe("isValidLogicalId", () => {
  it("accepts dot-separated identifiers", () => {
    expect(isValidLogicalId("checkout.confirmButton")).toBe(true);
    expect(isValidLogicalId("login.email")).toBe(true);
    expect(isValidLogicalId("page.form.field_2")).toBe(true);
    expect(isValidLogicalId("single")).toBe(true);
  });

  it("rejects malformed ids", () => {
    expect(isValidLogicalId("")).toBe(false);
    expect(isValidLogicalId(".leading")).toBe(false);
    expect(isValidLogicalId("trailing.")).toBe(false);
    expect(isValidLogicalId("double..dot")).toBe(false);
    expect(isValidLogicalId("with space")).toBe(false);
    expect(isValidLogicalId("1starts-with-digit")).toBe(false);
    expect(isValidLogicalId("dash-not")).toBe(false);
  });
});

describe("logicalIdToIdentifier", () => {
  it("converts dots to underscores", () => {
    expect(logicalIdToIdentifier("checkout.confirmButton")).toBe("checkout_confirmButton");
    expect(logicalIdToIdentifier("a.b.c")).toBe("a_b_c");
  });

  it("suffixes reserved words", () => {
    expect(logicalIdToIdentifier("page")).toBe("pageElement");
    expect(logicalIdToIdentifier("test")).toBe("testElement");
    expect(logicalIdToIdentifier("expect")).toBe("expectElement");
  });

  it("throws on invalid input", () => {
    expect(() => logicalIdToIdentifier("not valid")).toThrow(/Invalid element logical id/);
  });
});

describe("logicalIdSegments", () => {
  it("splits namespaces", () => {
    expect(logicalIdSegments("checkout.form.confirm")).toEqual(["checkout", "form", "confirm"]);
  });
});