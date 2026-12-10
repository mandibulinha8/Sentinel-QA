import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compileProject, type CompileProjectInput } from "./compile.js";

let outputDir: string;

beforeEach(() => {
  outputDir = mkdtempSync(join(tmpdir(), "sentinelqa-compile-"));
});

afterEach(() => {
  rmSync(outputDir, { recursive: true, force: true });
});

const LOGIN_TEST = {
  schemaVersion: "1",
  id: "AUTH-003",
  name: "Login with invalid password",
  suite: "auth",
  requirements: ["AUTH-REQ-001"],
  priority: "high",
  steps: [
    { kind: "navigate", target: "/login" },
    { kind: "fill", element: "login.email", value: "qa@example.com" },
    { kind: "fill", element: "login.password", value: "wrong" },
    { kind: "click", element: "login.submit" },
    {
      kind: "assert",
      target: { element: "login.errorMessage" },
      check: "contains",
      expected: "Invalid credentials",
      provenance: { source: "documented", ref: "AUTH-REQ-001" },
    },
  ],
};

const ELEMENTS = [
  {
    logicalId: "login.email",
    description: "Email field",
    candidates: [{ candidate: { strategy: "label", value: { text: "Email" } } }],
  },
  {
    logicalId: "login.password",
    candidates: [{ candidate: { strategy: "testid", value: "login-password" } }],
  },
  {
    logicalId: "login.submit",
    candidates: [
      { candidate: { strategy: "testid", value: "login-submit" }, meta: { rank: 2 } },
      { candidate: { strategy: "role", value: { role: "button", name: "Sign in" } }, meta: { rank: 5 } },
    ],
  },
  {
    logicalId: "login.errorMessage",
    candidates: [{ candidate: { strategy: "role", value: { role: "alert" } } }],
  },
];

function baseInput(overrides: Partial<CompileProjectInput> = {}): CompileProjectInput {
  return {
    projectName: "Reference App",
    outputDir,
    baseUrl: "http://localhost:5173",
    tests: [LOGIN_TEST],
    elements: ELEMENTS,
    ...overrides,
  };
}

function readFile(relativePath: string): string {
  return readFileSync(join(outputDir, relativePath), "utf8");
}

describe("compileProject", () => {
  it("generates a complete standalone project", async () => {
    const result = await compileProject(baseInput());
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    expect(result.compiledTests).toEqual(["AUTH-003"]);

    for (const file of [
      "package.json",
      "tsconfig.json",
      "playwright.config.ts",
      "README.md",
      "helpers/runtime.ts",
      "elements.ts",
      "tests/auth/AUTH-003.spec.ts",
      ".compiler-state.json",
    ]) {
      expect(existsSync(join(outputDir, file)), file).toBe(true);
    }

    const pkg = JSON.parse(readFile("package.json")) as { devDependencies: Record<string, string>; scripts: Record<string, string> };
    expect(pkg.devDependencies["@playwright/test"]).toBeTruthy();
    expect(pkg.scripts.test).toBe("playwright test");

    const config = readFile("playwright.config.ts");
    expect(config).toContain('baseURL: "http://localhost:5173"');
    expect(config).toContain('name: "chromium"');

    const elements = readFile("elements.ts");
    expect(elements).toContain('export const login_email = (page: Page): Locator => page.getByLabel("Email");');
    // Strategy priority wins over rank: testid (rank 2) beats role (rank 5).
    expect(elements).toContain('export const login_submit = (page: Page): Locator => page.getByTestId("login-submit");');
    expect(elements).toContain("// login.email — Email field (strategy: label)");

    const spec = readFile("tests/auth/AUTH-003.spec.ts");
    expect(spec).toContain('await login_email(ctx.page).fill("qa@example.com");');
    expect(spec).toContain("// PROVENANCE: documented (AUTH-REQ-001)");
    expect(spec).toContain('await expect(login_errorMessage(ctx.page)).toContainText("Invalid credentials");');
  });

  it("is incremental: unchanged tests are skipped", async () => {
    const first = await compileProject(baseInput());
    expect(first.compiledTests).toEqual(["AUTH-003"]);

    const second = await compileProject(baseInput());
    expect(second.ok).toBe(true);
    expect(second.compiledTests).toEqual([]);
    expect(second.skippedTests).toEqual(["AUTH-003"]);
    expect(second.writtenFiles).not.toContain("tests/auth/AUTH-003.spec.ts");
  });

  it("recompiles affected tests when a shared element changes", async () => {
    await compileProject(baseInput());

    const changed = ELEMENTS.map((element) =>
      element.logicalId === "login.email"
        ? { ...element, candidates: [{ candidate: { strategy: "id", value: "email-input" } }] }
        : element,
    );
    const result = await compileProject(baseInput({ elements: changed }));
    expect(result.compiledTests).toEqual(["AUTH-003"]);

    const elements = readFile("elements.ts");
    expect(elements).toContain('export const login_email = (page: Page): Locator => page.locator("#email-input");');
  });

  it("deletes specs of removed tests", async () => {
    await compileProject(baseInput());
    const result = await compileProject(baseInput({ tests: [] }));
    expect(result.ok).toBe(true);
    expect(result.deletedFiles).toContain("tests/auth/AUTH-003.spec.ts");
    expect(existsSync(join(outputDir, "tests/auth/AUTH-003.spec.ts"))).toBe(false);
  });

  it("resolves elements referenced only through a runFlow step", async () => {
    // Regression: a flow's elements are not in the test's own steps, so the
    // resolver must descend into referenced flows or codegen fails.
    const flowTest = {
      schemaVersion: "1",
      id: "FLOW-001",
      name: "Add two items via flow",
      suite: "flows",
      steps: [
        { kind: "navigate", target: "/items" },
        { kind: "runFlow", flow: "add-item", with: { name: "Chair" } },
        { kind: "runFlow", flow: "add-item", with: { name: "Lamp" } },
      ],
    };
    const flow = {
      id: "add-item",
      name: "Add item",
      params: ["name"],
      steps: [
        { kind: "fill", element: "item.name", value: "{{name}}" },
        { kind: "click", element: "item.add" },
      ],
    };
    const result = await compileProject(
      baseInput({
        tests: [flowTest],
        flows: [flow],
        elements: [
          { logicalId: "item.name", candidates: [{ candidate: { strategy: "testid", value: "item-name" } }] },
          { logicalId: "item.add", candidates: [{ candidate: { strategy: "testid", value: "item-add" } }] },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);

    const elements = readFile("elements.ts");
    expect(elements).toContain('export const item_name = (page: Page): Locator => page.getByTestId("item-name");');
    expect(elements).toContain('export const item_add = (page: Page): Locator => page.getByTestId("item-add");');
    const spec = readFile("tests/flows/FLOW-001.spec.ts");
    expect(spec).toContain("item_name");
    expect(spec).toContain("item_add");
  });

  it("forces full recompilation when incremental is disabled", async () => {
    await compileProject(baseInput());
    const result = await compileProject(baseInput({ incremental: false }));
    expect(result.compiledTests).toEqual(["AUTH-003"]);
  });

  it("reports unknown element references", async () => {
    const result = await compileProject(
      baseInput({
        tests: [
          {
            ...LOGIN_TEST,
            steps: [{ kind: "click", element: "ghost.button" }],
          },
        ],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.severity === "error" && d.message.includes("ghost.button"))).toBe(true);
  });

  it("reports ambiguous elements instead of picking one", async () => {
    const result = await compileProject(
      baseInput({
        elements: [
          {
            logicalId: "login.submit",
            candidates: [
              { candidate: { strategy: "testid", value: "a" } },
              { candidate: { strategy: "testid", value: "b" } },
            ],
          },
        ],
        tests: [{ ...LOGIN_TEST, steps: [{ kind: "click", element: "login.submit" }] }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("ambiguous"))).toBe(true);
  });

  it("refuses to compile ai-only elements", async () => {
    const result = await compileProject(
      baseInput({
        elements: [
          { logicalId: "canvas.point", candidates: [{ candidate: { strategy: "ai", value: { description: "the point" } } }] },
        ],
        tests: [{ ...LOGIN_TEST, steps: [{ kind: "click", element: "canvas.point" }] }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("deterministically"))).toBe(true);
  });

  it("rejects fragile css candidates under the default policy", async () => {
    const result = await compileProject(
      baseInput({
        elements: [
          { logicalId: "list.item", candidates: [{ candidate: { strategy: "css", value: "li:nth-child(2)" } }] },
        ],
        tests: [{ ...LOGIN_TEST, steps: [{ kind: "click", element: "list.item" }] }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("cannot be resolved"))).toBe(true);
  });

  it("validates fixtures and extension sources", async () => {
    const missingFixture = await compileProject(
      baseInput({
        tests: [{ ...LOGIN_TEST, setup: ["ghostFixture"], steps: [{ kind: "navigate", target: "/x" }] }],
      }),
    );
    expect(missingFixture.ok).toBe(false);
    expect(missingFixture.diagnostics.some((d) => d.message.includes("ghostFixture"))).toBe(true);

    const missingExtension = await compileProject(
      baseInput({
        tests: [
          {
            ...LOGIN_TEST,
            steps: [{ kind: "script", module: "./extensions/ghost", fn: "doThing" }],
          },
        ],
      }),
    );
    expect(missingExtension.ok).toBe(false);
    expect(missingExtension.diagnostics.some((d) => d.message.includes("./extensions/ghost"))).toBe(true);
  });

  it("compiles fixtures and extensions when sources are provided", async () => {
    const result = await compileProject(
      baseInput({
        fixtures: [{ name: "seedData", module: "./fixtures/seeds", export: "seedData" }],
        fixtureSources: { "./fixtures/seeds": "export function seedData(ctx: any): void { void ctx; }\n" },
        extensionSources: { "./extensions/helpers": "export function doThing(): void {}\n" },
        tests: [
          {
            ...LOGIN_TEST,
            setup: ["seedData"],
            steps: [
              { kind: "navigate", target: "/login" },
              { kind: "script", module: "./extensions/helpers", fn: "doThing" },
            ],
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    expect(existsSync(join(outputDir, "fixtures/index.ts"))).toBe(true);
    expect(existsSync(join(outputDir, "fixtures/seeds.ts"))).toBe(true);
    expect(existsSync(join(outputDir, "extensions/helpers.ts"))).toBe(true);

    const fixturesIndex = readFile("fixtures/index.ts");
    expect(fixturesIndex).toContain('import { seedData } from "./seeds.js";');
    expect(fixturesIndex).toContain('"seedData": seedData');

    const spec = readFile("tests/auth/AUTH-003.spec.ts");
    expect(spec).toContain('import { runFixture } from "../../fixtures/index.js";');
    expect(spec).toContain('await runFixture(ctx, "seedData");');
    expect(spec).toContain('import * as extension_0 from "../../extensions/helpers.js";');
    expect(spec).toContain("await extension_0.doThing();");
  });

  it("rejects invalid tests and duplicate ids", async () => {
    const result = await compileProject(
      baseInput({
        tests: [LOGIN_TEST, { ...LOGIN_TEST, name: "Duplicate" }],
      }),
    );
    expect(result.ok).toBe(false);
    expect(result.diagnostics.some((d) => d.message.includes("Duplicate test id"))).toBe(true);
  });

  it("determinism: same input produces identical output", async () => {
    const first = await compileProject(baseInput());
    const specFirst = readFile("tests/auth/AUTH-003.spec.ts");
    const elementsFirst = readFile("elements.ts");

    // Wipe and recompile from scratch (non-incremental) in a fresh dir.
    rmSync(outputDir, { recursive: true, force: true });
    outputDir = mkdtempSync(join(tmpdir(), "sentinelqa-compile-"));
    const second = await compileProject(baseInput({ outputDir }));
    expect(second.ok).toBe(true);
    expect(second.compiledTests).toEqual(["AUTH-003"]);
    expect(readFile("tests/auth/AUTH-003.spec.ts")).toBe(specFirst);
    expect(readFile("elements.ts")).toBe(elementsFirst);
    expect(first.ok).toBe(true);
  });
});