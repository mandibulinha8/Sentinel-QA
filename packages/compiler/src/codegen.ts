import type { Flow, Step, TestIr } from "@sentinelqa/ir";
import { hasPendingApproval } from "@sentinelqa/ir";
import { Code, toIdentifier } from "./util.js";
import { moduleStem } from "./templates.js";

/**
 * Code generation: Test IR + resolved elements -> Playwright spec source.
 *
 * Deterministic and pure: the same input always produces byte-identical
 * output. No AI, no timestamps, no environment-dependent values.
 */

export class CodegenError extends Error {}

export interface ResolvedElementInfo {
  logicalId: string;
  identifier: string;
  description: string | null;
  strategy: string;
  /** Playwright locator expression for elements.ts ("page.getByTestId(...)"). */
  expression: string;
}

export interface BuildSpecOptions {
  /** True when fixtures/index.ts will exist in the generated project. */
  fixturesRegistered: boolean;
  /** Extension module paths available to `script` steps. */
  extensionModules: ReadonlySet<string>;
}

export interface SpecBuildResult {
  source: string;
  elementRefs: string[];
  flowRefs: string[];
  extensionRefs: string[];
}

interface EmitState {
  /** Name of the runtime context variable in the current scope ("ctx"/"flowCtx"). */
  ctxVar: string;
  elements: Map<string, ResolvedElementInfo>;
  extensions: ReadonlySet<string>;
  elementRefs: Set<string>;
  flowsUsed: Set<string>;
  extensionsUsed: Set<string>;
  extensionAliases: Map<string, string>;
  apiCounter: number;
}

function json(value: unknown): string {
  return JSON.stringify(value);
}

/** Escapes a string for safe embedding inside a generated template literal. */
function tsTemplateSafe(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

function containsTemplate(value: string): boolean {
  return value.includes("{{");
}

function stringExpression(value: string, state: EmitState): string {
  return containsTemplate(value) ? `${state.ctxVar}.render(${json(value)})` : json(value);
}

/** Expression for arbitrary JSON values (deep-rendered only when needed). */
function valueExpression(value: unknown, state: EmitState): string {
  if (typeof value === "string") return stringExpression(value, state);
  const literal = json(value);
  return literal.includes("{{") ? `${state.ctxVar}.renderDeep(${literal})` : literal;
}

function elementExpression(logicalId: string, state: EmitState): string {
  const info = state.elements.get(logicalId);
  if (info === undefined) {
    throw new CodegenError(`Element "${logicalId}" is not resolved in this compilation`);
  }
  state.elementRefs.add(logicalId);
  return `${info.identifier}(${state.ctxVar}.page)`;
}

function extensionAlias(modulePath: string, state: EmitState): string {
  if (!state.extensions.has(modulePath)) {
    throw new CodegenError(`Script module "${modulePath}" has no trusted source in this compilation`);
  }
  const existing = state.extensionAliases.get(modulePath);
  if (existing !== undefined) return existing;
  const alias = `extension_${state.extensionAliases.size}`;
  state.extensionAliases.set(modulePath, alias);
  state.extensionsUsed.add(modulePath);
  return alias;
}

// ---------------------------------------------------------------------------
// Step emission
// ---------------------------------------------------------------------------

function emitSteps(steps: readonly Step[], code: Code, state: EmitState): void {
  for (const step of steps) {
    emitStep(step, code, state);
  }
}

function emitStep(step: Step, code: Code, state: EmitState): void {
  switch (step.kind) {
    case "navigate": {
      const target = stringExpression(step.target, state);
      if (step.waitUntil !== undefined) {
        code.line(`await ${state.ctxVar}.page.goto(${target}, { waitUntil: ${json(step.waitUntil)} });`);
      } else {
        code.line(`await ${state.ctxVar}.page.goto(${target});`);
      }
      break;
    }
    case "click": {
      const parts: string[] = [];
      if (step.button !== undefined) parts.push(`button: ${json(step.button)}`);
      if (step.modifiers !== undefined) parts.push(`modifiers: ${json(step.modifiers)}`);
      if (step.timeoutMs !== undefined) parts.push(`timeout: ${step.timeoutMs}`);
      const args = parts.length > 0 ? `({ ${parts.join(", ")} })` : "()";
      code.line(`await ${elementExpression(step.element, state)}.click${args};`);
      break;
    }
    case "fill": {
      code.line(`await ${elementExpression(step.element, state)}.fill(${stringExpression(step.value, state)});`);
      break;
    }
    case "select": {
      if (step.value !== undefined) {
        code.line(`await ${elementExpression(step.element, state)}.selectOption(${stringExpression(step.value, state)});`);
      } else {
        const options = (step.options ?? []).map((option) => stringExpression(option, state)).join(", ");
        code.line(`await ${elementExpression(step.element, state)}.selectOption([${options}]);`);
      }
      break;
    }
    case "check": {
      code.line(`await ${elementExpression(step.element, state)}.check();`);
      break;
    }
    case "uncheck": {
      code.line(`await ${elementExpression(step.element, state)}.uncheck();`);
      break;
    }
    case "hover": {
      code.line(`await ${elementExpression(step.element, state)}.hover();`);
      break;
    }
    case "pressKey": {
      code.line(`await ${state.ctxVar}.page.keyboard.press(${json(step.key)});`);
      break;
    }
    case "upload": {
      const files = step.files.map((file) => stringExpression(file, state)).join(", ");
      code.line(`await ${elementExpression(step.element, state)}.setInputFiles([${files}]);`);
      break;
    }
    case "waitFor": {
      if (step.element !== undefined) {
        const options =
          step.timeoutMs === undefined
            ? `state: ${json(step.state)}`
            : `state: ${json(step.state)}, timeout: ${step.timeoutMs}`;
        code.line(`await ${elementExpression(step.element, state)}.waitFor({ ${options} });`);
      }
      if (step.url !== undefined) {
        code.line(
          `await ${state.ctxVar}.page.waitForURL((url) => url.toString().includes(${stringExpression(step.url, state)}));`,
        );
      }
      if (step.text !== undefined) {
        code.line(
          `await ${state.ctxVar}.page.getByText(${stringExpression(step.text, state)}).first().waitFor({ state: ${json(step.state)} });`,
        );
      }
      if (step.loadState !== undefined) {
        code.line(`await ${state.ctxVar}.page.waitForLoadState(${json(step.loadState)});`);
      }
      break;
    }
    case "api": {
      state.apiCounter += 1;
      const responseVar = `apiResponse_${state.apiCounter}`;
      const parts: string[] = [`method: ${json(step.method)}`];
      if (step.headers !== undefined) parts.push(`headers: ${json(step.headers)}`);
      if (step.body !== undefined && step.method !== "GET" && step.method !== "HEAD") {
        parts.push(`data: ${valueExpression(step.body, state)}`);
      }
      code.line(
        `const ${responseVar} = await ${state.ctxVar}.page.request.fetch(${stringExpression(step.url, state)}, { ${parts.join(", ")} });`,
      );
      if (step.expectStatus !== undefined) {
        code.line(`expect(${responseVar}.status()).toBe(${step.expectStatus});`);
      }
      if (step.saveAs !== undefined) {
        code.line(`${state.ctxVar}.setVariable(${json(step.saveAs)}, await ${responseVar}.json());`);
      }
      break;
    }
    case "setVariable": {
      code.line(`${state.ctxVar}.setVariable(${json(step.name)}, ${stringExpression(step.value, state)});`);
      break;
    }
    case "runFlow": {
      state.flowsUsed.add(step.flow);
      const fn = flowFunctionName(step.flow);
      const entries = Object.entries(step.with ?? {})
        .map(([key, value]) => `${json(key)}: ${valueExpression(value, state)}`)
        .join(", ");
      code.line(`await ${fn}(${state.ctxVar}, { ${entries} });`);
      break;
    }
    case "if": {
      code.open(`if (${state.ctxVar}.condition(${json(step.when)}))`);
      emitSteps(step.then, code, state);
      if (step.else !== undefined && step.else.length > 0) {
        code.closeOpen("else");
        emitSteps(step.else, code, state);
      }
      code.close();
      break;
    }
    case "screenshot": {
      const argument = step.name === undefined ? "" : json(step.name);
      code.line(`await ${state.ctxVar}.screenshot(${argument});`);
      break;
    }
    case "script": {
      const alias = extensionAlias(step.module, state);
      const args = step.args === undefined ? "" : `...(${state.ctxVar}.renderDeep(${json(step.args)}) as unknown[])`;
      code.line(`await ${alias}.${step.fn}(${args});`);
      break;
    }
    case "assert": {
      emitAssert(step, code, state);
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

function emitAssert(step: Extract<Step, { kind: "assert" }>, code: Code, state: EmitState): void {
  const { provenance } = step;
  const pending = provenance.source === "observed" || provenance.source === "inferred";
  const refPart = provenance.ref === undefined ? "" : ` (${provenance.ref})`;
  const notePart = provenance.note === undefined ? "" : ` — ${provenance.note}`;
  code.line(`// PROVENANCE: ${provenance.source}${refPart}${notePart}`);
  if (pending) {
    code.line("// PENDING QA APPROVAL: observed/inferred behavior is NOT an approved expectation.");
  }

  const target = step.target as Record<string, unknown>;

  if ("element" in target) {
    emitElementAssert(step, target.element as string, code, state);
    return;
  }
  if ("value" in target) {
    const valueTarget = target.value as { element: string };
    const actual = `await ${elementExpression(valueTarget.element, state)}.inputValue()`;
    code.line(`expect(${actual}).${scalarMatcher(step, state)};`);
    return;
  }
  if ("url" in target) {
    code.line(`expect(await ${state.ctxVar}.page.url()).${scalarMatcher(step, state)};`);
    return;
  }
  if ("title" in target) {
    code.line(`expect(await ${state.ctxVar}.page.title()).${scalarMatcher(step, state)};`);
    return;
  }
  if ("variable" in target) {
    emitVariableAssert(step, target.variable as string, code, state);
    return;
  }
  throw new CodegenError(`Unsupported assert target: ${JSON.stringify(target)}`);
}

function emitElementAssert(step: Extract<Step, { kind: "assert" }>, logicalId: string, code: Code, state: EmitState): void {
  const locator = elementExpression(logicalId, state);
  switch (step.check) {
    case "visible":
      code.line(`await expect(${locator}).toBeVisible${matcherArgs(step)};`);
      return;
    case "hidden":
      code.line(`await expect(${locator}).toBeHidden${matcherArgs(step)};`);
      return;
    case "enabled":
      code.line(`await expect(${locator}).toBeEnabled${matcherArgs(step)};`);
      return;
    case "disabled":
      code.line(`await expect(${locator}).toBeDisabled${matcherArgs(step)};`);
      return;
    case "equals":
      code.line(`await expect(${locator}).toHaveText${matcherArgs(step, stringExpression(String(step.expected), state))};`);
      return;
    case "contains":
      code.line(`await expect(${locator}).toContainText${matcherArgs(step, stringExpression(String(step.expected), state))};`);
      return;
    case "matches":
      code.line(
        `await expect(${locator}).toHaveText${matcherArgs(step, `new RegExp(${stringExpression(String(step.expected), state)})`)};`,
      );
      return;
    case "count":
      code.line(`await expect(${locator}).toHaveCount${matcherArgs(step, json(step.expected))};`);
      return;
    case "attribute":
      code.line(
        `await expect(${locator}).toHaveAttribute${matcherArgs(step, json(step.attributeName), stringExpression(String(step.expected), state))};`,
      );
      return;
    default:
      throw new CodegenError(`Unsupported element check "${step.check}"`);
  }
}

/**
 * Renders the argument list of a matcher: "(...)" or "(<leading>, { timeout })".
 * Leading arguments come first (expected values, attribute names, ...).
 */
function matcherArgs(step: { timeoutMs?: number }, ...leading: string[]): string {
  const parts = [...leading];
  if (step.timeoutMs !== undefined) parts.push(`{ timeout: ${step.timeoutMs} }`);
  return parts.length > 0 ? `(${parts.join(", ")})` : "()";
}

function emitVariableAssert(step: Extract<Step, { kind: "assert" }>, name: string, code: Code, state: EmitState): void {
  const actual = `${state.ctxVar}.getVariable(${json(name)})`;
  if (step.check === "defined") {
    code.line(`expect(${actual}).toBeDefined();`);
    return;
  }
  if (step.check === "truthy") {
    code.line(`expect(${actual}).toBeTruthy();`);
    return;
  }
  if (step.check === "matches") {
    code.line(`expect(${actual}).toMatch(new RegExp(${stringExpression(String(step.expected), state)}));`);
    return;
  }
  // equals / contains keep the original value type (json literal).
  const matcher = step.check === "equals" ? "toBe" : "toContain";
  code.line(`expect(${actual}).${matcher}(${json(step.expected)});`);
}

/** Matcher call for scalar (string) actuals: toBe / toContain / toMatch. */
function scalarMatcher(step: Extract<Step, { kind: "assert" }>, state: EmitState): string {
  const expected = stringExpression(String(step.expected ?? ""), state);
  switch (step.check) {
    case "equals":
      return `toBe(${expected})`;
    case "contains":
      return `toContain(${expected})`;
    case "matches":
      return `toMatch(new RegExp(${expected}))`;
    default:
      throw new CodegenError(`Check "${step.check}" is not valid for scalar assert targets`);
  }
}

// ---------------------------------------------------------------------------
// Flows
// ---------------------------------------------------------------------------

export function flowFunctionName(flowId: string): string {
  return `flow_${toIdentifier(flowId, "flow")}`;
}

/**
 * Flow ids referenced by steps, transitively, in dependency order
 * (dependencies first). Cycles are reported, not followed.
 */
export function collectFlowRefs(steps: readonly Step[], flowsById: Map<string, Flow>): { ordered: string[]; cycles: string[] } {
  const ordered: string[] = [];
  const cycles: string[] = [];
  const visited = new Set<string>();
  const stack = new Set<string>();

  const visit = (stepsList: readonly Step[]): void => {
    for (const step of stepsList) {
      if (step.kind === "runFlow") {
        const id = step.flow;
        if (stack.has(id)) {
          if (!cycles.includes(id)) cycles.push(id);
          continue;
        }
        if (visited.has(id)) continue;
        const flow = flowsById.get(id);
        if (flow === undefined) continue; // reported by reference validation
        visited.add(id);
        stack.add(id);
        visit(flow.steps);
        stack.delete(id);
        ordered.push(id); // post-order: dependencies first
      } else if (step.kind === "if") {
        visit(step.then);
        if (step.else !== undefined) visit(step.else);
      }
    }
  };
  visit(steps);
  // Post-order emission already yields dependencies first.
  return { ordered, cycles };
}

function buildFlowFunction(flow: Flow, state: EmitState): string {
  const code = new Code();
  const savedCtxVar = state.ctxVar;
  state.ctxVar = "flowCtx";
  code.open(
    `async function ${flowFunctionName(flow.id)}(ctx: RuntimeContext, params: Record<string, unknown>): Promise<void>`,
  );
  code.line("const flowCtx = ctx.withParams(params);");
  emitSteps(flow.steps, code, state);
  code.close();
  state.ctxVar = savedCtxVar;
  return code.toString();
}

// ---------------------------------------------------------------------------
// Spec file
// ---------------------------------------------------------------------------

export function buildSpecFile(
  test: TestIr,
  flowsById: Map<string, Flow>,
  elements: Map<string, ResolvedElementInfo>,
  options: BuildSpecOptions,
): SpecBuildResult {
  const state: EmitState = {
    ctxVar: "ctx",
    elements,
    extensions: options.extensionModules,
    elementRefs: new Set(),
    flowsUsed: new Set(),
    extensionsUsed: new Set(),
    extensionAliases: new Map(),
    apiCounter: 0,
  };

  // Resolve referenced flows (transitively, dependencies first).
  const { ordered: flowOrder, cycles } = collectFlowRefs(test.steps, flowsById);
  if (cycles.length > 0) {
    throw new CodegenError(`Test ${test.id}: cyclic flow references: ${cycles.join(", ")}`);
  }
  flowOrder.forEach((id) => state.flowsUsed.add(id));

  // Flow functions first (they may reference elements/extensions).
  const flowSources: string[] = [];
  for (const flowId of flowOrder) {
    const flow = flowsById.get(flowId);
    if (flow === undefined) {
      throw new CodegenError(`Test ${test.id}: unknown flow "${flowId}"`);
    }
    flowSources.push(buildFlowFunction(flow, state));
  }

  // Test body (collects element/extension references).
  const bodyCode = new Code();
  emitTestBody(test, bodyCode, state);

  // Imports (after all references are known).
  const imports: string[] = ['import { test, expect } from "@playwright/test";'];
  const elementIdentifiers = [...state.elementRefs]
    .sort((a, b) => a.localeCompare(b))
    .map((logicalId) => {
      const info = elements.get(logicalId);
      if (info === undefined) throw new CodegenError(`Element "${logicalId}" was not resolved`);
      return info.identifier;
    });
  if (elementIdentifiers.length > 0) {
    imports.push(`import { ${elementIdentifiers.join(", ")} } from "../../elements.js";`);
  }
  imports.push(
    flowOrder.length > 0
      ? 'import { createRuntime, type RuntimeContext } from "../../helpers/runtime.js";'
      : 'import { createRuntime } from "../../helpers/runtime.js";',
  );
  if (test.setup.length > 0 || test.teardown.length > 0) {
    if (!options.fixturesRegistered) {
      throw new CodegenError(`Test ${test.id} uses fixtures but the project has no fixture catalog`);
    }
    imports.push('import { runFixture } from "../../fixtures/index.js";');
  }
  for (const modulePath of [...state.extensionAliases.keys()].sort()) {
    const alias = state.extensionAliases.get(modulePath)!;
    imports.push(`import * as ${alias} from "../../extensions/${moduleStem(modulePath)}.js";`);
  }

  const code = new Code();
  code.line("// Generated by SentinelQA compiler — DO NOT EDIT.");
  code.line(`// Test: ${test.id} — ${test.name}`);
  code.line(`// Suite: ${test.suite} | Priority: ${test.priority} | Oracle mode: ${test.oracleMode}`);
  if (test.requirements.length > 0) code.line(`// Requirements: ${test.requirements.join(", ")}`);
  if (test.tags.length > 0) code.line(`// Tags: ${test.tags.join(", ")}`);
  if (hasPendingApproval(test.steps)) {
    code.line("// WARNING: this test contains assertions pending QA approval (observed/inferred provenance).");
  }
  code.line();
  for (const importLine of imports) code.line(importLine);
  code.line();
  for (const flowSource of flowSources) {
    for (const line of flowSource.replace(/\n$/, "").split("\n")) code.line(line);
    code.line();
  }
  for (const line of bodyCode.lines) code.line(line);

  return {
    source: code.toString(),
    elementRefs: [...state.elementRefs].sort(),
    flowRefs: [...state.flowsUsed].sort(),
    extensionRefs: [...state.extensionsUsed].sort(),
  };
}

function emitTestBody(test: TestIr, code: Code, state: EmitState): void {
  const hasSetup = test.setup.length > 0;
  const hasTeardown = test.teardown.length > 0;

  const emitFixtures = (names: readonly string[], reverse = false): void => {
    const ordered = reverse ? [...names].reverse() : names;
    for (const name of ordered) {
      code.line(`await runFixture(ctx, ${json(name)});`);
    }
  };

  const emitBody = (): void => {
    emitFixtures(test.setup);
    if (hasSetup) code.line();
    emitSteps(test.steps, code, state);
  };

  const emitRuntime = (extraPart: string): void => {
    const variables = `variables: ${json(test.variables)}`;
    const data = `data: ${json(test.data)}`;
    const parts = [variables, data];
    if (extraPart.length > 0) parts.push(extraPart);
    code.line(`const ctx = createRuntime({ page, testInfo, ${parts.join(", ")} });`);
    code.line();
  };

  if (test.matrix !== undefined) {
    code.line(`const rows: Array<Record<string, unknown>> = ${json(test.matrix)};`);
    code.line();
    code.openRaw("rows.forEach((row, rowIndex) => {");
    // The row interpolation must survive into the generated code.
    code.open(`test(\`${tsTemplateSafe(test.name)} [row \${rowIndex + 1}]\`, async ({ page }, testInfo) =>`);
    emitRuntime("row");
    if (hasTeardown) {
      code.open("try");
      emitBody();
      code.closeOpen("finally");
      emitFixtures(test.teardown, true);
      code.close();
    } else {
      emitBody();
    }
    code.close(");");
    code.close(");");
    return;
  }

  code.open(`test(${json(test.name)}, async ({ page }, testInfo) =>`);
  emitRuntime("");
  if (hasTeardown) {
    code.open("try");
    emitBody();
    code.closeOpen("finally");
    emitFixtures(test.teardown, true);
    code.close();
  } else {
    emitBody();
  }
  code.close(");");
}

// ---------------------------------------------------------------------------
// elements.ts
// ---------------------------------------------------------------------------

export function buildElementsFile(resolved: readonly ResolvedElementInfo[]): string {
  const lines: string[] = [
    "// Generated by SentinelQA compiler — DO NOT EDIT.",
    "// Semantic element locators resolved from the SentinelQA Element Registry.",
    "// Logical ids (stable references used by tests) map to validated Playwright locators.",
    'import type { Locator, Page } from "@playwright/test";',
    "",
  ];
  for (const info of resolved) {
    const description = info.description === null || info.description === undefined ? "" : ` — ${info.description}`;
    lines.push(`// ${info.logicalId}${description} (strategy: ${info.strategy})`);
    lines.push(`export const ${info.identifier} = (page: Page): Locator => ${info.expression};`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}