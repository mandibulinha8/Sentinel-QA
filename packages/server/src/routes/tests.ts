import { NotFoundError, ValidationError } from "@sentinelqa/core";
import { buildSpecFile, collectFlowRefs, locatorExpression, type ResolvedElementInfo } from "@sentinelqa/compiler";
import { logicalIdToIdentifier, resolveLocator } from "@sentinelqa/elements";
import { assertStepSchema, collectElementReferences, parseFlow, testIrSchema, type AssertStep, type Flow, type TestIr } from "@sentinelqa/ir";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

/**
 * Recorded-test review routes (instructions §12, Phase 4): list/read tests
 * and flows, drive the review lifecycle (draft → approved → archived) and
 * add explicit human assertions. Recorder-generated assertions stay
 * `observed` until a QA approves them — the API never invents expectations.
 */

const addAssertionSchema = z.object({
  target: z.union([
    z.object({ element: z.string().min(1) }),
    z.object({ url: z.literal(true) }),
    z.object({ title: z.literal(true) }),
  ]),
  check: z.enum([
    "visible",
    "hidden",
    "enabled",
    "disabled",
    "equals",
    "contains",
    "matches",
    "count",
    "attribute",
    "defined",
    "truthy",
  ]),
  expected: z.union([z.string(), z.number(), z.boolean()]).optional(),
  attributeName: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
});

const patchTestSchema = z.object({
  name: z.string().min(1).optional(),
  status: z.enum(["draft", "approved", "archived"]).optional(),
});

/**
 * Generates the Playwright spec source for one Test IR: resolves every
 * referenced element (direct + through flows) under the locator policy and
 * runs codegen. Throws when a reference cannot be resolved. Shared by the
 * code preview and the project export (instructions §11: tests export as
 * native Playwright code runnable via `npx playwright test`).
 */
function generateSpecSource(
  deps: ServerDeps,
  projectId: string,
  ir: TestIr,
): { source: string; elementRefs: string[] } {
  const tests = deps.tests;
  const elements = deps.elements;
  if (tests === undefined || elements === undefined) {
    throw new ServiceUnavailableError("Tests/elements repositories are not configured");
  }
  const policy = deps.config.locatorPolicy;
  const testIdAttribute = "data-testid";

  const flowsById = new Map<string, Flow>();
  for (const flowRecord of tests.listFlows(projectId)) {
    flowsById.set(flowRecord.id, parseFlow(flowRecord.ir));
  }
  const flowOrder = collectFlowRefs(ir.steps, flowsById);
  if (flowOrder.cycles.length > 0) {
    throw new ValidationError(`Cyclic flow references (${flowOrder.cycles.join(", ")})`);
  }

  const refs = new Set(collectElementReferences(ir.steps));
  for (const flowId of flowOrder.ordered) {
    const flow = flowsById.get(flowId);
    if (flow !== undefined) collectElementReferences(flow.steps).forEach((ref) => refs.add(ref));
  }
  const resolved = new Map<string, ResolvedElementInfo>();
  const unresolved: string[] = [];
  for (const ref of refs) {
    const element = elements.getByLogicalId(projectId, ref);
    if (element === undefined) {
      unresolved.push(ref);
      continue;
    }
    const resolution = resolveLocator(element.candidates, policy);
    if (resolution.status !== "resolved" || resolution.candidate === undefined) {
      unresolved.push(ref);
      continue;
    }
    resolved.set(ref, {
      logicalId: ref,
      identifier: logicalIdToIdentifier(ref),
      description: element.description,
      strategy: resolution.candidate.candidate.strategy,
      expression: locatorExpression(resolution.candidate.candidate, testIdAttribute),
    });
  }
  if (unresolved.length > 0) {
    throw new ValidationError(`Cannot generate code — unresolved elements: ${[...new Set(unresolved)].join(", ")}`);
  }

  const spec = buildSpecFile(ir, flowsById, resolved, {
    fixturesRegistered: false,
    extensionModules: new Set<string>(),
  });
  return { source: spec.source, elementRefs: spec.elementRefs };
}

export function registerTestsRoutes(app: FastifyInstance, deps: ServerDeps): void {
  function requireTests() {
    if (deps.tests === undefined) {
      throw new ServiceUnavailableError("Test repository is not configured on this server");
    }
    return deps.tests;
  }

  function requireElements() {
    if (deps.elements === undefined) {
      throw new ServiceUnavailableError("Element registry is not configured on this server");
    }
    return deps.elements;
  }

  function requireProject(projectId: string): void {
    if (deps.projects.get(projectId) === undefined) {
      throw new NotFoundError(`Project ${projectId} not found`);
    }
  }

  function requireTest(projectId: string, testId: string) {
    const tests = requireTests();
    const record = tests.getTest(projectId, testId);
    if (record === undefined) throw new NotFoundError(`Test ${testId} not found in project ${projectId}`);
    return record;
  }

  /** Recorded/generated tests of a project (filter by review status). */
  app.get("/api/projects/:projectId/tests", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const tests = requireTests();
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const status = typeof raw["status"] === "string" ? raw["status"] : undefined;
    const items = tests.listTests(projectId, status !== undefined ? { status: status as never } : {});
    return { items };
  });

  /** One test with its full IR (steps, assertions with provenance, metadata). */
  app.get("/api/projects/:projectId/tests/:testId", async (request) => {
    const { projectId, testId } = request.params as { projectId: string; testId: string };
    requireProject(projectId);
    return requireTest(projectId, testId);
  });

  /** Review lifecycle: rename and/or move status (draft → approved → archived). */
  app.patch("/api/projects/:projectId/tests/:testId", async (request) => {
    const { projectId, testId } = request.params as { projectId: string; testId: string };
    requireProject(projectId);
    const tests = requireTests();
    requireTest(projectId, testId);
    const parsed = patchTestSchema.safeParse(request.body);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid test patch (missing/invalid: ${paths})`);
    }
    const updated = tests.updateTest(projectId, testId, parsed.data);
    if (updated === undefined) throw new NotFoundError(`Test ${testId} not found`);
    return updated;
  });

  /**
   * Adds an explicit human assertion (instructions §12: "permitir añadir
   * assertions explícitas"). The new step carries `approved` provenance — a
   * person declared the expectation; observed recorder assertions stay as-is.
   */
  app.post("/api/projects/:projectId/tests/:testId/assertions", async (request) => {
    const { projectId, testId } = request.params as { projectId: string; testId: string };
    requireProject(projectId);
    const tests = requireTests();
    const record = requireTest(projectId, testId);
    const parsed = addAssertionSchema.safeParse(request.body);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid assertion (missing/invalid: ${paths})`);
    }

    const ir = record.ir as TestIr;
    const declared = parsed.data.target;
    const target =
      "element" in declared
        ? { element: declared.element }
        : "url" in declared
          ? ({ url: true } as const)
          : ({ title: true } as const);
    const step: AssertStep = {
      kind: "assert",
      target,
      check: parsed.data.check,
      ...(parsed.data.expected !== undefined ? { expected: parsed.data.expected } : {}),
      ...(parsed.data.attributeName !== undefined ? { attributeName: parsed.data.attributeName } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      provenance: {
        source: "approved",
        note: "Explicit assertion added by a QA during recording review",
      },
    };
    // Validate the single step first (schema superRefines), then the whole IR.
    let validatedStep: AssertStep;
    try {
      validatedStep = assertStepSchema.parse(step);
      testIrSchema.parse({ ...ir, steps: [...ir.steps, validatedStep] });
    } catch (error) {
      if (error instanceof z.ZodError) {
        const paths = error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
        throw new ValidationError(`Invalid assertion (missing/invalid: ${paths})`);
      }
      throw error;
    }
    const nextIr: TestIr = { ...ir, steps: [...ir.steps, validatedStep] };

    const updated = tests.updateTest(projectId, testId, { ir: nextIr });
    if (updated === undefined) throw new NotFoundError(`Test ${testId} not found`);
    return updated;
  });

  /**
   * Generated Playwright source preview (instructions §16: Test Builder shows
   * the IR + a preview of the compiled code). Pure codegen over the persisted
   * IR + registry elements — no project is written to disk.
   */
  app.get("/api/projects/:projectId/tests/:testId/code", async (request) => {
    const { projectId, testId } = request.params as { projectId: string; testId: string };
    requireProject(projectId);
    const record = requireTest(projectId, testId);
    const { source, elementRefs } = generateSpecSource(deps, projectId, record.ir as TestIr);
    return { testId, source, elementRefs };
  });

  /**
   * Project export (instructions §11): every test as native Playwright source
   * + the Test IR + the element registry + reusable flows + a README. The
   * bundle is the portable source of truth; feeding the IR/elements through
   * the compiler yields a standalone project runnable via `npx playwright test`.
   */
  app.get("/api/projects/:projectId/export", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const tests = requireTests();
    const elements = requireElements();
    const project = deps.projects.get(projectId)!;

    const exported = tests.listTests(projectId).map((record) => {
      const ir = record.ir as TestIr;
      let source: string | null = null;
      let codegenError: string | null = null;
      try {
        source = generateSpecSource(deps, projectId, ir).source;
      } catch (error) {
        // A test with unresolved elements still exports its IR (source null).
        codegenError = error instanceof Error ? error.message : String(error);
      }
      return { id: record.id, suite: record.suite, name: record.name, status: record.status, ir, source, codegenError };
    });

    const readme = [
      "# SentinelQA test export",
      "",
      `Project: ${project.name}`,
      "",
      "Each test is provided as its Test IR (source of truth) and, when all",
      "referenced elements resolve, its generated Playwright source.",
      "",
      "To run: compile the IR + elements into a standalone Playwright project",
      "(the platform's build flow does this), then:",
      "",
      "    npx playwright test",
      "",
      `Tests: ${exported.length}`,
    ].join("\n");

    return {
      project: { id: project.id, name: project.name },
      readme,
      tests: exported,
      elements: elements.listByProject(projectId),
      flows: tests.listFlows(projectId),
    };
  });

  /** Reusable flows detected from recordings. */
  app.get("/api/projects/:projectId/flows", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const tests = requireTests();
    return { items: tests.listFlows(projectId) };
  });

  /** Element registry entries of a project (review evidence for recordings). */
  app.get("/api/projects/:projectId/elements", async (request) => {
    const { projectId } = request.params as { projectId: string };
    requireProject(projectId);
    const elements = requireElements();
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const status = typeof raw["status"] === "string" ? raw["status"] : undefined;
    const items = elements.listByProject(projectId, status !== undefined ? { status: status as never } : {});
    return { items };
  });
}
