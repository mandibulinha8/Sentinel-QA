import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  assertValidLogicalId,
  locatedCandidateSchema,
  logicalIdToIdentifier,
  resolveLocator,
  type LocatedCandidate,
  type LocatorPolicy,
} from "@sentinelqa/elements";
import {
  fixtureSchema,
  parseFlow,
  parseTestIr,
  validateReferences,
  type Flow,
  type FixtureDefinition,
  type Step,
  type TestIr,
} from "@sentinelqa/ir";
import {
  buildElementsFile,
  buildSpecFile,
  CodegenError,
  type ResolvedElementInfo,
} from "./codegen.js";
import { locatorExpression, LocatorCodeError } from "./locatorCode.js";
import {
  fixturesIndexTemplate,
  generatedPackageJson,
  generatedReadme,
  generatedTsConfig,
  moduleStem,
  playwrightConfigTemplate,
  RUNTIME_TS,
} from "./templates.js";
import { hashCanonical } from "./util.js";

/**
 * Deterministic project compiler (ADR-0003): Test IR + Element Registry +
 * trusted fixtures/extensions -> standalone Playwright Test project.
 *
 * No AI is involved. Compilation is incremental: unchanged tests (same IR,
 * same resolved elements, same flows/fixtures) are not rewritten; changes to
 * shared elements recompile every test that references them.
 */

export interface ElementInput {
  logicalId: string;
  description?: string | null;
  /** Raw located candidates: [{ candidate, meta? }]. */
  candidates?: unknown;
}

export interface CompileProjectInput {
  projectName: string;
  outputDir: string;
  baseUrl?: string;
  browser?: "chromium" | "firefox" | "webkit";
  testIdAttribute?: string;
  playwrightVersion?: string;
  typescriptVersion?: string;
  nodeTypesVersion?: string;
  /** Raw Test IR documents (validated internally). */
  tests: unknown[];
  /** Raw flow documents. */
  flows?: unknown[];
  /** Project elements (registry subset relevant to this compilation). */
  elements?: ElementInput[];
  /** Partial locator policy; defaults to the standard deterministic policy. */
  policy?: Partial<LocatorPolicy>;
  /** Raw fixture definitions (catalog). */
  fixtures?: unknown[];
  /** Trusted fixture module sources, keyed by catalog `module` path. */
  fixtureSources?: Record<string, string>;
  /** Trusted extension module sources, keyed by IR `module` path. */
  extensionSources?: Record<string, string>;
  /** Skip unchanged tests (default: true). */
  incremental?: boolean;
}

export interface CompileDiagnostic {
  severity: "error" | "warning";
  testId?: string;
  message: string;
}

export interface CompileResult {
  ok: boolean;
  outputDir: string;
  writtenFiles: string[];
  deletedFiles: string[];
  compiledTests: string[];
  skippedTests: string[];
  diagnostics: CompileDiagnostic[];
}

interface CompilerState {
  version: 1;
  /** testId -> content hash */
  hashes: Record<string, string>;
  /** relative spec path -> testId */
  specs: Record<string, string>;
}

const STATE_FILE = ".compiler-state.json";
const STATE_VERSION = 1;

export const DEFAULT_PLAYWRIGHT_VERSION = "1.65.2";
export const DEFAULT_TYPESCRIPT_VERSION = "^7.0.2";
export const DEFAULT_NODE_TYPES_VERSION = "^26.6.12";

const DEFAULT_POLICY: LocatorPolicy = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
  ambiguityPolicy: "flag",
  forbidFragile: true,
};

interface ParsedElement {
  logicalId: string;
  description: string | null;
  candidates: LocatedCandidate[];
}

function safeSpecName(testId: string): string {
  return testId.replace(/[^A-Za-z0-9._-]/g, "_");
}

function collectScriptModules(steps: readonly Step[], into: Set<string>): void {
  for (const step of steps) {
    if (step.kind === "script") into.add(step.module);
    if (step.kind === "if") {
      collectScriptModules(step.then, into);
      if (step.else !== undefined) collectScriptModules(step.else, into);
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function compileProject(input: CompileProjectInput): Promise<CompileResult> {
  const outputDir = resolve(input.outputDir);
  const browser = input.browser ?? "chromium";
  const testIdAttribute = input.testIdAttribute ?? "data-testid";
  const incremental = input.incremental ?? true;
  const policy: LocatorPolicy = { ...DEFAULT_POLICY, ...input.policy };

  const diagnostics: CompileDiagnostic[] = [];
  const fail = (message: string, testId?: string): void => {
    diagnostics.push({ severity: "error", ...(testId !== undefined ? { testId } : {}), message });
  };

  // -- Flows -----------------------------------------------------------------
  const flows = new Map<string, Flow>();
  (input.flows ?? []).forEach((raw, index) => {
    try {
      const flow = parseFlow(raw);
      if (flows.has(flow.id)) {
        fail(`Duplicate flow id "${flow.id}" (index ${index})`);
        return;
      }
      flows.set(flow.id, flow);
    } catch (error) {
      fail(`Invalid flow at index ${index}: ${errorMessage(error)}`);
    }
  });

  // -- Fixtures --------------------------------------------------------------
  const fixtureDefinitions: FixtureDefinition[] = [];
  const fixtureNames = new Set<string>();
  const fixtureExportNames = new Set<string>();
  (input.fixtures ?? []).forEach((raw, index) => {
    const result = fixtureSchema.safeParse(raw);
    if (!result.success) {
      fail(`Invalid fixture at index ${index}: ${result.error.issues.map((i) => i.message).join("; ")}`);
      return;
    }
    const fixture = result.data;
    if (fixtureNames.has(fixture.name)) {
      fail(`Duplicate fixture name "${fixture.name}" (index ${index})`);
      return;
    }
    if (fixtureExportNames.has(fixture.export)) {
      fail(`Duplicate fixture export "${fixture.export}" (index ${index})`);
      return;
    }
    fixtureNames.add(fixture.name);
    fixtureExportNames.add(fixture.export);
    fixtureDefinitions.push(fixture);
  });

  const fixtureSources = input.fixtureSources ?? {};
  for (const fixture of fixtureDefinitions) {
    if (!existsIn(fixtureSources, fixture.module)) {
      fail(`Fixture "${fixture.name}" declares module "${fixture.module}" but no trusted source was provided`);
    }
  }

  // -- Elements ----------------------------------------------------------------
  const elementInputs = input.elements ?? [];
  const parsedElements = new Map<string, ParsedElement>();
  for (const elementInput of elementInputs) {
    try {
      assertValidLogicalId(elementInput.logicalId);
    } catch (error) {
      fail(errorMessage(error));
      continue;
    }
    if (parsedElements.has(elementInput.logicalId)) {
      fail(`Duplicate element "${elementInput.logicalId}"`);
      continue;
    }
    const rawCandidates = elementInput.candidates ?? [];
    if (!Array.isArray(rawCandidates)) {
      fail(`Element "${elementInput.logicalId}": candidates must be an array`);
      continue;
    }
    const candidates: LocatedCandidate[] = [];
    let candidatesValid = true;
    rawCandidates.forEach((raw, index) => {
      const result = locatedCandidateSchema.safeParse(raw);
      if (!result.success) {
        fail(
          `Element "${elementInput.logicalId}" candidate ${index}: ${result.error.issues
            .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
            .join("; ")}`,
        );
        candidatesValid = false;
        return;
      }
      candidates.push(result.data);
    });
    if (candidatesValid) {
      parsedElements.set(elementInput.logicalId, {
        logicalId: elementInput.logicalId,
        description: elementInput.description ?? null,
        candidates,
      });
    }
  }

  // -- Tests -------------------------------------------------------------------
  const tests: TestIr[] = [];
  const testIds = new Set<string>();
  input.tests.forEach((raw, index) => {
    try {
      const test = parseTestIr(raw);
      if (testIds.has(test.id)) {
        fail(`Duplicate test id "${test.id}" (index ${index})`);
        return;
      }
      testIds.add(test.id);
      tests.push(test);
    } catch (error) {
      fail(`Invalid test at index ${index}: ${errorMessage(error)}`);
    }
  });

  // -- Cross-validation ---------------------------------------------------------
  const knownElementIds = new Set(parsedElements.keys());
  const resolvedByTest = new Map<string, Map<string, ResolvedElementInfo>>();
  const flowsByTest = new Map<string, string[]>();
  const extensionModulesByTest = new Map<string, Set<string>>();
  const fixtureNamesByTest = new Map<string, Set<string>>();

  for (const test of tests) {
    const references = validateReferences(test, { knownElements: knownElementIds, flows });
    for (const element of references.unknownElements) {
      fail(`Test ${test.id}: unknown element "${element}"`, test.id);
    }
    for (const flow of references.unknownFlows) {
      fail(`Test ${test.id}: unknown flow "${flow}"`, test.id);
    }
    for (const issue of references.flowParamIssues) {
      fail(
        `Test ${test.id}: flow ${issue.flowId} parameter mismatch — missing [${issue.missing.join(", ")}], unknown [${issue.unknown.join(", ")}]`,
        test.id,
      );
    }

    // Resolve elements referenced by this test — including elements reached
    // transitively through runFlow steps (a flow's elements are only
    // resolvable when the spec that runs the flow is generated).
    const resolved = new Map<string, ResolvedElementInfo>();
    const resolvedFlows = new Set<string>();
    const visitSteps = (steps: readonly Step[]): void => {
      for (const step of steps) {
        const refs = elementRefsOf(step);
        for (const ref of refs) {
          if (resolved.has(ref)) continue;
          const element = parsedElements.get(ref);
          if (element === undefined) continue; // already reported as unknown
          const resolution = resolveLocator(element.candidates, policy);
          if (resolution.status !== "resolved" || resolution.candidate === undefined) {
            fail(
              `Test ${test.id}: element "${ref}" cannot be resolved deterministically (${resolution.status}${
                resolution.reason ? `: ${resolution.reason}` : ""
              })`,
              test.id,
            );
            continue;
          }
          const identifier = logicalIdToIdentifier(ref);
          try {
            const expression = locatorExpression(resolution.candidate.candidate, testIdAttribute);
            resolved.set(ref, {
              logicalId: ref,
              identifier,
              description: element.description,
              strategy: resolution.candidate.candidate.strategy,
              expression,
            });
          } catch (error) {
            if (error instanceof LocatorCodeError) {
              fail(`Test ${test.id}: element "${ref}": ${error.message}`, test.id);
            } else {
              throw error;
            }
          }
        }
        if (step.kind === "if") {
          visitSteps(step.then);
          if (step.else !== undefined) visitSteps(step.else);
        }
        if (step.kind === "runFlow" && !resolvedFlows.has(step.flow)) {
          const flow = flows.get(step.flow);
          if (flow !== undefined) {
            resolvedFlows.add(step.flow); // cycle guard
            visitSteps(flow.steps);
          }
        }
      }
    };
    visitSteps(test.steps);
    resolvedByTest.set(test.id, resolved);

    // Flows (transitive) for hashing.
    const flowRefs: string[] = [];
    const seenFlows = new Set<string>();
    const visitFlows = (steps: readonly Step[]): void => {
      for (const step of steps) {
        if (step.kind === "runFlow" && !seenFlows.has(step.flow) && flows.has(step.flow)) {
          seenFlows.add(step.flow);
          flowRefs.push(step.flow);
          visitFlows(flows.get(step.flow)!.steps);
        }
        if (step.kind === "if") {
          visitFlows(step.then);
          if (step.else !== undefined) visitFlows(step.else);
        }
      }
    };
    visitFlows(test.steps);
    flowsByTest.set(test.id, flowRefs.sort());

    // Script modules.
    const scriptModules = new Set<string>();
    collectScriptModules(test.steps, scriptModules);
    const extensionSources = input.extensionSources ?? {};
    for (const modulePath of scriptModules) {
      if (!existsIn(extensionSources, modulePath)) {
        fail(`Test ${test.id}: script module "${modulePath}" has no trusted source in this compilation`, test.id);
      }
    }
    extensionModulesByTest.set(test.id, scriptModules);

    // Fixtures used.
    const usedFixtures = new Set<string>([...test.setup, ...test.teardown]);
    for (const name of usedFixtures) {
      if (!fixtureNames.has(name)) {
        fail(`Test ${test.id}: fixture "${name}" is not registered in the catalog`, test.id);
      }
    }
    fixtureNamesByTest.set(test.id, usedFixtures);
  }

  if (diagnostics.some((d) => d.severity === "error")) {
    return {
      ok: false,
      outputDir,
      writtenFiles: [],
      deletedFiles: [],
      compiledTests: [],
      skippedTests: [],
      diagnostics,
    };
  }

  // -- Incremental hashing -------------------------------------------------------
  const statePath = join(outputDir, STATE_FILE);
  let state: CompilerState = { version: STATE_VERSION, hashes: {}, specs: {} };
  if (existsSync(statePath)) {
    try {
      const previous = JSON.parse(await readFile(statePath, "utf8")) as Partial<CompilerState>;
      if (previous.version === STATE_VERSION && typeof previous.hashes === "object" && previous.hashes !== null) {
        state = {
          version: STATE_VERSION,
          hashes: { ...previous.hashes },
          specs: { ...previous.specs },
        };
      }
    } catch {
      // Corrupted state: start fresh.
    }
  }

  const hashFor = (test: TestIr): string => {
    const resolvedInfo = [...(resolvedByTest.get(test.id)?.values() ?? [])].sort((a, b) =>
      a.logicalId.localeCompare(b.logicalId),
    );
    const flowDefs = (flowsByTest.get(test.id) ?? []).map((id) => flows.get(id));
    const usedFixtureDefs = fixtureDefinitions.filter((f) => fixtureNamesByTest.get(test.id)?.has(f.name));
    return hashCanonical({
      test,
      resolvedElements: resolvedInfo,
      flows: flowDefs,
      fixtures: usedFixtureDefs,
      testIdAttribute,
      baseUrl: input.baseUrl ?? null,
      browser,
    });
  };

  const compiledTests: string[] = [];
  const skippedTests: string[] = [];
  const hashes: Record<string, string> = {};
  for (const test of tests) {
    const hash = hashFor(test);
    hashes[test.id] = hash;
    if (incremental && state.hashes[test.id] === hash) {
      skippedTests.push(test.id);
    } else {
      compiledTests.push(test.id);
    }
  }

  // -- File generation ------------------------------------------------------------
  const writtenFiles: string[] = [];
  const deletedFiles: string[] = [];

  const write = async (relativePath: string, content: string): Promise<void> => {
    const fullPath = join(outputDir, relativePath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, "utf8");
    writtenFiles.push(relativePath);
  };

  // Stale specs: previous state references tests that no longer exist.
  for (const [relPath, testId] of Object.entries(state.specs)) {
    if (!testIds.has(testId)) {
      const fullPath = join(outputDir, relPath);
      if (existsSync(fullPath)) {
        await rm(fullPath);
        deletedFiles.push(relPath);
      }
    }
  }

  // Static project files (always rewritten; cheap and avoids drift).
  await write(
    "package.json",
    generatedPackageJson({
      projectName: input.projectName,
      playwrightVersion: input.playwrightVersion ?? DEFAULT_PLAYWRIGHT_VERSION,
      typescriptVersion: input.typescriptVersion ?? DEFAULT_TYPESCRIPT_VERSION,
      nodeTypesVersion: input.nodeTypesVersion ?? DEFAULT_NODE_TYPES_VERSION,
    }),
  );
  await write("tsconfig.json", generatedTsConfig());
  await write(
    "playwright.config.ts",
    playwrightConfigTemplate({
      ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
      browser,
      testIdAttribute,
    }),
  );
  await write("README.md", generatedReadme(input.projectName, tests.length));
  await write("helpers/runtime.ts", RUNTIME_TS);

  // elements.ts: union of every element referenced by any test (compiled or skipped).
  const allElements = new Map<string, ResolvedElementInfo>();
  for (const test of tests) {
    for (const [logicalId, info] of resolvedByTest.get(test.id) ?? []) {
      allElements.set(logicalId, info);
    }
  }
  const sortedElements = [...allElements.values()].sort((a, b) => a.logicalId.localeCompare(b.logicalId));
  await write("elements.ts", buildElementsFile(sortedElements));

  // Fixtures.
  if (fixtureDefinitions.length > 0) {
    await write(
      "fixtures/index.ts",
      fixturesIndexTemplate(
        fixtureDefinitions.map((fixture) => ({
          name: fixture.name,
          module: fixture.module,
          export: fixture.export,
        })),
      ),
    );
    for (const fixture of fixtureDefinitions) {
      const source = fixtureSources[fixture.module];
      if (source !== undefined) {
        await write(`fixtures/${moduleStem(fixture.module)}.ts`, source);
      }
    }
  }

  // Trusted extension modules referenced by any test.
  const referencedExtensions = new Set<string>();
  for (const test of tests) {
    for (const modulePath of extensionModulesByTest.get(test.id) ?? []) {
      referencedExtensions.add(modulePath);
    }
  }
  for (const modulePath of [...referencedExtensions].sort()) {
    const source = input.extensionSources?.[modulePath];
    if (source !== undefined) {
      await write(`extensions/${moduleStem(modulePath)}.ts`, source);
    }
  }

  // Specs for changed tests.
  const specs: Record<string, string> = {};
  const extensionModules = new Set(Object.keys(input.extensionSources ?? {}));
  for (const test of tests) {
    const relPath = `tests/${test.suite}/${safeSpecName(test.id)}.spec.ts`;
    specs[relPath] = test.id;
    if (!compiledTests.includes(test.id)) continue;

    const result = buildSpecFile(test, flows, resolvedByTest.get(test.id) ?? new Map(), {
      fixturesRegistered: fixtureDefinitions.length > 0,
      extensionModules,
    });
    await write(relPath, result.source);
  }

  // State file.
  await write(STATE_FILE, `${JSON.stringify({ version: STATE_VERSION, hashes, specs }, null, 2)}\n`);

  return {
    ok: true,
    outputDir,
    writtenFiles,
    deletedFiles,
    compiledTests: compiledTests.sort(),
    skippedTests: skippedTests.sort(),
    diagnostics,
  };
}

function existsIn(record: Record<string, string>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Element logical ids referenced by one step (shallow). */
function elementRefsOf(step: Step): string[] {
  switch (step.kind) {
    case "click":
    case "fill":
    case "select":
    case "check":
    case "uncheck":
    case "hover":
    case "upload":
      return [step.element];
    case "waitFor":
      return step.element === undefined ? [] : [step.element];
    case "assert": {
      const target = step.target as Record<string, unknown>;
      const refs: string[] = [];
      if (typeof target.element === "string") refs.push(target.element);
      const value = target.value as { element?: unknown } | undefined;
      if (value !== undefined && typeof value.element === "string") refs.push(value.element);
      return refs;
    }
    default:
      return [];
  }
}