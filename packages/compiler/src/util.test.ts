import { describe, expect, it } from "vitest";
import { Code, canonicalJson, hashCanonical, sha256, slugify, toIdentifier } from "./util.js";

describe("canonicalJson", () => {
  it("sorts object keys recursively", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe(
      '{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}',
    );
  });

  it("keeps array order", () => {
    expect(canonicalJson([2, 1])).toBe("[2,1]");
  });

  it("is stable regardless of insertion order", () => {
    const a = canonicalJson({ x: 1, y: 2 });
    const b = canonicalJson({ y: 2, x: 1 });
    expect(a).toBe(b);
  });
});

describe("hashCanonical / sha256", () => {
  it("produces stable 64-char hex digests", () => {
    expect(hashCanonical({ b: 1, a: 2 })).toBe(hashCanonical({ a: 2, b: 1 }));
    expect(hashCanonical({ a: 2 })).not.toBe(hashCanonical({ a: 3 }));
    expect(sha256("x")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("slugify", () => {
  it("normalizes names", () => {
    expect(slugify("ERPNext QA")).toBe("erpnext-qa");
    expect(slugify("  !!  ")).toBe("project");
  });
});

describe("toIdentifier", () => {
  it("replaces invalid characters and prefixes when needed", () => {
    expect(toIdentifier("FLOW-1")).toBe("FLOW_1");
    expect(toIdentifier("123")).toBe("_123");
    expect(toIdentifier("ok_name")).toBe("ok_name");
  });
});

describe("Code", () => {
  it("emits indented blocks", () => {
    const code = new Code();
    code.line("top");
    code.open("if (x)");
    code.line("inner");
    code.closeOpen("else");
    code.line("other");
    code.close();
    code.line("back");
    expect(code.lines).toEqual(["top", "if (x) {", "  inner", "} else {", "  other", "}", "back"]);
  });

  it("block() closes automatically", () => {
    const code = new Code();
    code.block("function f()", () => {
      code.line("body");
    });
    expect(code.lines).toEqual(["function f() {", "  body", "}"]);
  });

  it("toString ends with newline", () => {
    const code = new Code();
    code.line("x");
    expect(code.toString()).toBe("x\n");
  });
});