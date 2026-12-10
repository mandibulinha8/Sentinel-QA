import { describe, expect, it } from "vitest";
import {
  fixtureCatalogSchema,
  flowSchema,
  stepSchema,
  testIrSchema,
} from "./schema.js";

const minimalTest = {
  schemaVersion: "1",
  id: "AUTH-003",
  name: "Login with invalid password",
  suite: "auth",
  steps: [{ kind: "navigate", target: "login" }],
};

describe("testIrSchema", () => {
  it("parses a minimal test and fills defaults", () => {
    const parsed = testIrSchema.parse(minimalTest);
    expect(parsed.id).toBe("AUTH-003");
    expect(parsed.priority).toBe("medium");
    expect(parsed.tags).toEqual([]);
    expect(parsed.variables).toEqual({});
    expect(parsed.data).toEqual({});
    expect(parsed.setup).toEqual([]);
    expect(parsed.teardown).toEqual([]);
    expect(parsed.oracleMode).toBe("requirement");
    expect(parsed.metadata.generatedBy).toBe("manual");
  });

  it("rejects invalid documents", () => {
    expect(testIrSchema.safeParse({ ...minimalTest, schemaVersion: "2" }).success).toBe(false);
    expect(testIrSchema.safeParse({ ...minimalTest, steps: [] }).success).toBe(false);
    expect(testIrSchema.safeParse({ ...minimalTest, suite: "Auth Suite!" }).success).toBe(false);
    expect(testIrSchema.safeParse({ ...minimalTest, id: "" }).success).toBe(false);
    expect(testIrSchema.safeParse({ ...minimalTest, name: "" }).success).toBe(false);
  });

  it("rejects duplicate tags and setup fixtures", () => {
    const dupTags = { ...minimalTest, tags: ["smoke", "smoke"] };
    expect(testIrSchema.safeParse(dupTags).success).toBe(false);
    const dupSetup = { ...minimalTest, setup: ["createUser", "createUser"] };
    expect(testIrSchema.safeParse(dupSetup).success).toBe(false);
  });

  it("accepts matrix parameterization", () => {
    const parsed = testIrSchema.parse({
      ...minimalTest,
      matrix: [{ email: "a@b.c", password: "x" }, { email: "d@e.f", password: "y" }],
    });
    expect(parsed.matrix).toHaveLength(2);
  });
});

describe("stepSchema", () => {
  it("parses every step kind", () => {
    const steps = [
      { kind: "navigate", target: "/login" },
      { kind: "click", element: "login.submit", modifiers: ["Control"] },
      { kind: "fill", element: "login.email", value: "{{user.email}}" },
      { kind: "select", element: "form.country", value: "ES" },
      { kind: "check", element: "form.terms" },
      { kind: "uncheck", element: "form.newsletter" },
      { kind: "hover", element: "menu.account" },
      { kind: "pressKey", key: "Enter" },
      { kind: "upload", element: "form.avatar", files: ["a.png"] },
      { kind: "waitFor", element: "dashboard.ready", state: "visible" },
      { kind: "api", method: "POST", url: "/api/login", body: { user: "x" }, expectStatus: 200, saveAs: "login" },
      { kind: "setVariable", name: "token", value: "{{login.accessToken}}" },
      { kind: "runFlow", flow: "FLOW-1", with: { role: "admin" } },
      { kind: "screenshot", name: "after-login" },
      { kind: "script", module: "./extensions/helpers", fn: "seedCart", args: [1] },
    ];
    for (const step of steps) {
      expect(stepSchema.safeParse(step).success, JSON.stringify(step)).toBe(true);
    }
  });

  it("applies waitFor state default and requires a target", () => {
    const parsed = stepSchema.parse({ kind: "waitFor", url: "/dashboard" });
    expect(parsed).toMatchObject({ state: "visible" });
    expect(stepSchema.safeParse({ kind: "waitFor" }).success).toBe(false);
  });

  it("select requires exactly one of value/options", () => {
    expect(stepSchema.safeParse({ kind: "select", element: "x", value: "a", options: ["b"] }).success).toBe(false);
    expect(stepSchema.safeParse({ kind: "select", element: "x" }).success).toBe(false);
    expect(stepSchema.safeParse({ kind: "select", element: "x", options: ["a", "b"] }).success).toBe(true);
  });

  it("parses nested if steps recursively", () => {
    const parsed = stepSchema.parse({
      kind: "if",
      when: "{{user.isAdmin}}",
      then: [
        { kind: "click", element: "admin.panel" },
        { kind: "if", when: "{{user.canDelete}}", then: [{ kind: "click", element: "delete.button" }] },
      ],
      else: [{ kind: "assert", target: { element: "notice.readOnly" }, check: "visible", provenance: { source: "documented" } }],
    });
    expect(parsed.kind).toBe("if");
  });

  it("rejects unknown step kinds", () => {
    expect(stepSchema.safeParse({ kind: "teleport", element: "x" }).success).toBe(false);
  });
});

describe("assertStepSchema cross-validation", () => {
  const base = { kind: "assert" as const, provenance: { source: "documented" as const } };

  it("accepts stateless element checks without expected", () => {
    expect(stepSchema.safeParse({ ...base, target: { element: "submit" }, check: "visible" }).success).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { element: "submit" }, check: "enabled" }).success).toBe(true);
  });

  it("stateless checks reject expected values and non-element targets", () => {
    expect(stepSchema.safeParse({ ...base, target: { element: "x" }, check: "visible", expected: "yes" }).success).toBe(false);
    expect(stepSchema.safeParse({ ...base, target: { url: true }, check: "visible" }).success).toBe(false);
  });

  it("equals/contains/matches require expected", () => {
    expect(stepSchema.safeParse({ ...base, target: { element: "x" }, check: "equals" }).success).toBe(false);
    expect(
      stepSchema.safeParse({ ...base, target: { element: "x" }, check: "contains", expected: "Invalid" }).success,
    ).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { url: true }, check: "contains", expected: "/dashboard" }).success).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { title: true }, check: "equals", expected: "Home" }).success).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { variable: "token" }, check: "contains", expected: "abc" }).success).toBe(true);
  });

  it("count requires numeric expected on element targets", () => {
    expect(stepSchema.safeParse({ ...base, target: { element: "rows" }, check: "count", expected: 3 }).success).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { element: "rows" }, check: "count", expected: "3" }).success).toBe(false);
    expect(stepSchema.safeParse({ ...base, target: { url: true }, check: "count", expected: 1 }).success).toBe(false);
  });

  it("attribute requires attributeName and expected", () => {
    expect(
      stepSchema.safeParse({ ...base, target: { element: "input" }, check: "attribute", attributeName: "type", expected: "password" }).success,
    ).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { element: "input" }, check: "attribute", expected: "password" }).success).toBe(false);
  });

  it("defined/truthy only apply to variables", () => {
    expect(stepSchema.safeParse({ ...base, target: { variable: "token" }, check: "defined" }).success).toBe(true);
    expect(stepSchema.safeParse({ ...base, target: { element: "x" }, check: "defined" }).success).toBe(false);
  });

  it("provenance is mandatory", () => {
    const { provenance: _drop, ...withoutProvenance } = {
      ...base,
      target: { element: "x" },
      check: "visible",
    };
    expect(stepSchema.safeParse(withoutProvenance).success).toBe(false);
    expect(stepSchema.safeParse({ ...base, target: { element: "x" }, check: "visible", provenance: { source: "guessed" } }).success).toBe(false);
  });
});

describe("flowSchema and fixtureCatalogSchema", () => {
  it("parses flows with params", () => {
    const flow = flowSchema.parse({
      id: "FLOW-LOGIN",
      name: "Login flow",
      params: ["username", "password"],
      steps: [
        { kind: "fill", element: "login.email", value: "{{username}}" },
        { kind: "fill", element: "login.password", value: "{{password}}" },
      ],
    });
    expect(flow.params).toEqual(["username", "password"]);
    expect(flowSchema.safeParse({ id: "F", name: "n", steps: [] }).success).toBe(false);
    expect(flowSchema.safeParse({ id: "F", name: "n", steps: [{ kind: "click" }] }).success).toBe(false);
  });

  it("parses fixture catalogs", () => {
    const catalog = fixtureCatalogSchema.parse([
      { name: "createTestUser", module: "./fixtures/users", export: "createTestUser" },
    ]);
    expect(catalog[0]!.scope).toBe("test");
    expect(fixtureCatalogSchema.safeParse([{ name: "9bad", module: "x", export: "y" }]).success).toBe(false);
    expect(fixtureCatalogSchema.safeParse([{ name: "bad-export", module: "x", export: "y" }]).success).toBe(false);
  });
});