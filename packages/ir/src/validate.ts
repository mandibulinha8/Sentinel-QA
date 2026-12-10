import { ValidationError, type Provenance } from "@sentinelqa/core";
import {
  fixtureCatalogSchema,
  flowSchema,
  testIrSchema,
  type Flow,
  type FixtureCatalog,
  type Step,
  type TestIr,
} from "./schema.js";
import { extractTemplateRefs } from "./templates.js";

/**
 * IR parsing, normalization and static cross-validation (instructions §10).
 */

export function parseTestIr(raw: unknown): TestIr {
  const result = testIrSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`Invalid test IR: ${formatIssues(result.error.issues)}`, {
      details: result.error.issues,
    });
  }
  return result.data;
}

export function parseFlow(raw: unknown): Flow {
  const result = flowSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`Invalid flow: ${formatIssues(result.error.issues)}`, {
      details: result.error.issues,
    });
  }
  return result.data;
}

export function parseFixtureCatalog(raw: unknown): FixtureCatalog {
  const result = fixtureCatalogSchema.safeParse(raw);
  if (!result.success) {
    throw new ValidationError(`Invalid fixture catalog: ${formatIssues(result.error.issues)}`, {
      details: result.error.issues,
    });
  }
  return result.data;
}

function formatIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[]): string {
  return issues.map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`).join("; ");
}

// ---------------------------------------------------------------------------
// Static reference collection
// ---------------------------------------------------------------------------

/** Collects every element logicalId referenced by a step tree (recursively). */
export function collectElementReferences(steps: readonly Step[]): string[] {
  const refs: string[] = [];
  const walk = (step: Step): void => {
    switch (step.kind) {
      case "click":
      case "fill":
      case "select":
      case "check":
      case "uncheck":
      case "hover":
      case "upload":
        refs.push(step.element);
        break;
      case "waitFor":
        if (step.element !== undefined) refs.push(step.element);
        break;
      case "assert": {
        const target = step.target as Record<string, unknown>;
        if (typeof target.element === "string") refs.push(target.element);
        const value = target.value as { element?: string } | undefined;
        if (value !== undefined && typeof value.element === "string") refs.push(value.element);
        break;
      }
      case "if":
        step.then.forEach(walk);
        step.else?.forEach(walk);
        break;
      default:
        break;
    }
  };
  steps.forEach(walk);
  return refs;
}

/** Collects every `{{ref}}` used in string leaves of a step tree. */
export function collectTemplateRefs(steps: readonly Step[]): string[] {
  const refs = new Set<string>();
  const walkValue = (value: unknown): void => {
    if (typeof value === "string") {
      extractTemplateRefs(value).forEach((ref) => refs.add(ref));
    } else if (Array.isArray(value)) {
      value.forEach(walkValue);
    } else if (value !== null && typeof value === "object") {
      Object.values(value).forEach(walkValue);
    }
  };
  const walkStep = (step: Step): void => {
    // `when` and step payloads: walk all string fields generically, except
    // element/target identifiers which are not templates.
    for (const [key, value] of Object.entries(step)) {
      if (key === "element" || key === "target" || key === "flow" || key === "module" || key === "kind") continue;
      walkValue(value);
    }
    if (step.kind === "if") {
      step.then.forEach(walkStep);
      step.else?.forEach(walkStep);
    }
  };
  steps.forEach(walkStep);
  return [...refs];
}

export interface ReferenceValidationResult {
  unknownElements: string[];
  unknownFlows: string[];
  /** Flows referenced with missing/extra parameters. */
  flowParamIssues: { flowId: string; missing: string[]; unknown: string[] }[];
}

/**
 * Validates that every element and flow referenced by the test exists, and
 * that runFlow parameters match the flow declarations.
 */
export function validateReferences(
  test: TestIr,
  options: { knownElements?: Iterable<string>; flows?: Map<string, Flow> } = {},
): ReferenceValidationResult {
  const elementRefs = collectElementReferences(test.steps);
  const knownElements =
    options.knownElements !== undefined ? new Set(options.knownElements) : undefined;
  const unknownElements =
    knownElements !== undefined
      ? [...new Set(elementRefs.filter((ref) => !knownElements.has(ref)))]
      : [];

  const unknownFlows = new Set<string>();
  const flowParamIssues: ReferenceValidationResult["flowParamIssues"] = [];

  const checkFlowUsage = (steps: readonly Step[]): void => {
    for (const step of steps) {
      if (step.kind === "runFlow" && options.flows !== undefined) {
        const flow = options.flows.get(step.flow);
        if (flow === undefined) {
          unknownFlows.add(step.flow);
        } else {
          const provided = new Set(Object.keys(step.with ?? {}));
          const declared = new Set(flow.params);
          const missing = flow.params.filter((param) => !provided.has(param));
          const unknown = [...provided].filter((param) => !declared.has(param));
          if (missing.length > 0 || unknown.length > 0) {
            flowParamIssues.push({ flowId: flow.id, missing, unknown });
          }
        }
      }
      if (step.kind === "if") {
        checkFlowUsage(step.then);
        checkFlowUsage(step.else ?? []);
      }
    }
  };
  checkFlowUsage(test.steps);

  return {
    unknownElements,
    unknownFlows: [...unknownFlows],
    flowParamIssues,
  };
}

/** Throws ValidationError when reference validation finds problems. */
export function assertValidReferences(test: TestIr, options: Parameters<typeof validateReferences>[1]): void {
  const result = validateReferences(test, options);
  const problems: string[] = [];
  if (result.unknownElements.length > 0) {
    problems.push(`unknown elements: ${result.unknownElements.join(", ")}`);
  }
  if (result.unknownFlows.length > 0) {
    problems.push(`unknown flows: ${result.unknownFlows.join(", ")}`);
  }
  for (const issue of result.flowParamIssues) {
    problems.push(
      `flow ${issue.flowId}: missing params [${issue.missing.join(", ")}], unknown params [${issue.unknown.join(", ")}]`,
    );
  }
  if (problems.length > 0) {
    throw new ValidationError(`Test ${test.id} reference validation failed: ${problems.join("; ")}`);
  }
}

// ---------------------------------------------------------------------------
// Provenance helpers (Test Oracle Management)
// ---------------------------------------------------------------------------

/** Every assertion provenance of a test (recursively through if branches). */
export function collectProvenances(steps: readonly Step[]): Provenance[] {
  const out: Provenance[] = [];
  const walk = (step: Step): void => {
    if (step.kind === "assert") {
      out.push(step.provenance as Provenance);
    }
    if (step.kind === "if") {
      step.then.forEach(walk);
      step.else?.forEach(walk);
    }
  };
  steps.forEach(walk);
  return out;
}

/** True when the test contains assertions whose provenance awaits QA approval. */
export function hasPendingApproval(steps: readonly Step[]): boolean {
  return collectProvenances(steps).some((provenance) =>
    provenance.source === "observed" || provenance.source === "inferred",
  );
}