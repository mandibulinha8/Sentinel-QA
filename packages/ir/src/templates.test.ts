import { describe, expect, it } from "vitest";
import {
  TemplateError,
  coerceBoolean,
  extractTemplateRefs,
  renderDeep,
  renderTemplate,
  resolvePath,
} from "./templates.js";

describe("extractTemplateRefs", () => {
  it("extracts ordered, deduplicated references", () => {
    expect(extractTemplateRefs("{{a}} and {{ b.c }} and {{a}}")).toEqual(["a", "b.c"]);
    expect(extractTemplateRefs("no templates here")).toEqual([]);
  });

  it("ignores malformed braces", () => {
    expect(extractTemplateRefs("{{ }} {{1abc}} {{a-b}}")).toEqual([]);
  });
});

describe("resolvePath", () => {
  it("resolves dot paths", () => {
    const context = { user: { email: "a@b.c", tags: ["x"] } };
    expect(resolvePath(context, "user.email")).toBe("a@b.c");
    expect(resolvePath(context, "user.tags")).toEqual(["x"]);
    expect(resolvePath(context, "user.missing.deep")).toBeUndefined();
    expect(resolvePath(context, "nope")).toBeUndefined();
  });
});

describe("renderTemplate", () => {
  it("renders string, number and boolean values", () => {
    const context = { name: "Ada", attempts: 3, isAdmin: true };
    expect(renderTemplate("Hello {{name}}, attempts={{attempts}}, admin={{isAdmin}}", context)).toBe(
      "Hello Ada, attempts=3, admin=true",
    );
  });

  it("stringifies objects as JSON", () => {
    expect(renderTemplate("{{payload}}", { payload: { a: 1 } })).toBe('{"a":1}');
  });

  it("throws TemplateError listing missing refs", () => {
    let caught: unknown;
    try {
      renderTemplate("{{a}}/{{b.c}}", { a: "x" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TemplateError);
    expect((caught as TemplateError).refs).toEqual(["b.c"]);
    expect((caught as TemplateError).message).toContain("{{b.c}}");
  });

  it("leaves templates untouched when there are none", () => {
    expect(renderTemplate("plain text", {})).toBe("plain text");
  });
});

describe("renderDeep", () => {
  it("renders nested structures", () => {
    const context = { user: { email: "u@v.w" }, suffix: "-test" };
    const rendered = renderDeep(
      { email: "{{user.email}}", list: ["{{suffix}}", { tag: "{{suffix}}" }], count: 5, ok: true },
      context,
    );
    expect(rendered).toEqual({
      email: "u@v.w",
      list: ["-test", { tag: "-test" }],
      count: 5,
      ok: true,
    });
  });
});

describe("coerceBoolean", () => {
  it("accepts boolean-like values", () => {
    expect(coerceBoolean(true, "x")).toBe(true);
    expect(coerceBoolean("true", "x")).toBe(true);
    expect(coerceBoolean(" TRUE ", "x")).toBe(true);
    expect(coerceBoolean(1, "x")).toBe(true);
    expect(coerceBoolean(false, "x")).toBe(false);
    expect(coerceBoolean("false", "x")).toBe(false);
    expect(coerceBoolean(0, "x")).toBe(false);
  });

  it("rejects anything else", () => {
    expect(() => coerceBoolean("yes", "x")).toThrow(TemplateError);
    expect(() => coerceBoolean(2, "x")).toThrow(TemplateError);
    expect(() => coerceBoolean(undefined, "x")).toThrow(TemplateError);
    expect(() => coerceBoolean({}, "x")).toThrow(TemplateError);
  });
});