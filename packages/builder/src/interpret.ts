import type { AiService } from "@sentinelqa/ai";
import { stepSchema, type Step } from "@sentinelqa/ir";
import { z } from "zod";
import { interpretationSchema, type BuildContext, type InterpretationPayload } from "./contracts.js";

/**
 * Case interpretation (instructions §13.2–13.5): turns an approved test case
 * into IR action steps + an assertion mapping.
 *
 * Two paths:
 * - AI interpretation (when a chat surface is provided): the model maps case
 *   steps to known elements and expected results to assertion checks. Its
 *   output is Zod-validated and hard-constrained: element references must
 *   exist in the resolved set, fill values must come from the case data, and
 *   every expected result must be covered. Provenance/description of assertions
 *   NEVER come from the model (the builder assembles them from the case).
 * - Deterministic interpretation: pattern matching against the known designer
 *   case templates (EP "Enter X in \"Y\" and submit the form."), used for
 *   CI-reproducible builds without any provider. Cases that do not match a
 *   known template are reported as not-buildable (missing knowledge).
 */

/** Minimal structural view of an approved test case (decoupled from designer). */
export interface CaseLike {
  id: string;
  title: string;
  description: string;
  objective: string;
  requirementIds: string[];
  preconditions: string[];
  testData: Array<Record<string, unknown>>;
  steps: Array<{ order: number; action: string; data?: Record<string, unknown> }>;
  expectedResults: Array<{
    description: string;
    provenance: { source: string; ref?: string; note?: string };
  }>;
  oracleMode: string;
  priority: string;
  risk: string;
  confidence: number;
}

export interface InterpretResult {
  steps: Step[];
  assertions: InterpretationPayload["assertions"];
  justification: string | null;
  diagnostics: string[];
  /** Which interpretation path produced the result. */
  source: "ai" | "deterministic";
}

export interface InterpretOptions {
  /** Minimal chat surface (real AiService or a simulated stub in CI). */
  chat?: Pick<AiService, "chat">;
  correlationId?: string;
  jobId?: string;
  /** Abort signal forwarded to the provider (job cancellation). */
  signal?: AbortSignal;
}

// ---------------------------------------------------------------------------
// Shared validation of an interpretation payload against case + context
// ---------------------------------------------------------------------------

function templateRefIdentifier(logicalId: string): string {
  return logicalId.replace(/[^A-Za-z0-9_]/g, "_");
}

function collectCaseValues(testCase: CaseLike): Set<string> {
  const values = new Set<string>();
  for (const row of testCase.testData) {
    for (const value of Object.values(row)) {
      if (typeof value === "string") values.add(value);
      else if (typeof value === "number" || typeof value === "boolean") values.add(String(value));
    }
  }
  return values;
}

/**
 * Validates an interpretation payload. Returns the sanitized payload plus
 * diagnostics; `null` when the payload violates a hard constraint (the caller
 * must reject the interpretation entirely in that case).
 */
export function validateInterpretation(
  payload: InterpretationPayload,
  testCase: CaseLike,
  context: BuildContext,
): { payload: InterpretationPayload; diagnostics: string[] } | null {
  const knownElements = new Set(context.elements.map((element) => element.logicalId));
  const knownPages = new Set(context.pages.map((page) => page.urlPattern));
  const caseValues = collectCaseValues(testCase);
  const diagnostics: string[] = [];
  // Matrix mode (multiple data rows): fill templates reference identifier-safe
  // names derived from the test data keys. Literal mode: no templates allowed.
  const matrixTemplates = new Set<string>(
    testCase.testData.length > 1
      ? testCase.testData.flatMap((row) => Object.keys(row).map(templateRefIdentifier))
      : [],
  );

  // -- Action steps ---------------------------------------------------------
  const steps: Step[] = [];
  for (const raw of payload.steps) {
    if (raw.kind === "navigate") {
      if (raw.target === undefined) return null;
      const isUrl = /^(https?:\/\/|\/|#)/.test(raw.target);
      if (!isUrl && !knownPages.has(raw.target)) {
        diagnostics.push(`navigate target "${raw.target}" is neither a URL nor a known KB page`);
        return null;
      }
      steps.push({ kind: "navigate", target: raw.target });
      continue;
    }
    if (raw.kind === "screenshot") {
      steps.push(raw.name !== undefined ? { kind: "screenshot", name: raw.name } : { kind: "screenshot" });
      continue;
    }
    if (raw.element === undefined || !knownElements.has(raw.element)) {
      diagnostics.push(`step references unknown element "${raw.element ?? "(none)"}"`);
      return null;
    }
    switch (raw.kind) {
      case "fill": {
        if (raw.value === undefined) return null;
        // Data provenance: fill values must come from the case data (literal)
        // or be a {{template}} reference resolvable in matrix mode. Invented
        // data is rejected.
        const templateMatch = /^\{\{([A-Za-z0-9_]+)\}\}$/.exec(raw.value);
        if (templateMatch !== null) {
          if (!matrixTemplates.has(templateMatch[1]!)) {
            diagnostics.push(`fill template "{{${templateMatch[1]}}}" is not resolvable from the case test data`);
            return null;
          }
        } else if (!caseValues.has(raw.value)) {
          diagnostics.push(`fill value "${raw.value}" does not come from the case test data`);
          return null;
        }
        steps.push({ kind: "fill", element: raw.element, value: raw.value });
        break;
      }
      case "click":
        steps.push({ kind: "click", element: raw.element });
        break;
      case "select": {
        if (raw.value === undefined) return null;
        steps.push({ kind: "select", element: raw.element, value: raw.value });
        break;
      }
      case "check":
        steps.push({ kind: "check", element: raw.element });
        break;
      case "uncheck":
        steps.push({ kind: "uncheck", element: raw.element });
        break;
      case "hover":
        steps.push({ kind: "hover", element: raw.element });
        break;
      case "waitFor": {
        const targets = [raw.element, raw.text].filter((value) => value !== undefined);
        if (targets.length === 0) return null;
        steps.push({
          kind: "waitFor",
          ...(raw.element !== undefined ? { element: raw.element } : {}),
          ...(raw.text !== undefined ? { text: raw.text } : {}),
          // The IR schema defaults `state` to "visible"; the Step type is the
          // output shape, so the default is materialized here.
          state: raw.state ?? "visible",
          ...(raw.timeoutMs !== undefined ? { timeoutMs: raw.timeoutMs } : {}),
        });
        break;
      }
      default:
        return null;
    }
  }

  // -- Assertion mapping -----------------------------------------------------
  const expectedCount = testCase.expectedResults.length;
  if (expectedCount === 0) {
    diagnostics.push("case has no expected results to assert");
    return null;
  }
  const covered = new Set<number>();
  for (const assertion of payload.assertions) {
    if (assertion.expectedIndex >= expectedCount) {
      diagnostics.push(`assertion references expected result ${assertion.expectedIndex} (case has ${expectedCount})`);
      return null;
    }
    if (covered.has(assertion.expectedIndex)) {
      diagnostics.push(`expected result ${assertion.expectedIndex} is asserted more than once`);
      return null;
    }
    covered.add(assertion.expectedIndex);
    if ("element" in assertion.target && !knownElements.has(assertion.target.element)) {
      diagnostics.push(`assertion references unknown element "${assertion.target.element}"`);
      return null;
    }
    if (assertion.check === "attribute" && assertion.attributeName === undefined) return null;
    if (["equals", "contains", "matches", "count"].includes(assertion.check) && assertion.expected === undefined) {
      return null;
    }
  }
  for (let index = 0; index < expectedCount; index++) {
    if (!covered.has(index)) {
      diagnostics.push(`expected result ${index} ("${testCase.expectedResults[index]!.description}") is not covered by any assertion`);
      return null;
    }
  }

  return { payload, diagnostics };
}

// ---------------------------------------------------------------------------
// AI interpretation
// ---------------------------------------------------------------------------

function interpretationPrompt(testCase: CaseLike, context: BuildContext): string {
  const material = {
    case: {
      id: testCase.id,
      title: testCase.title,
      objective: testCase.objective,
      description: testCase.description,
      requirements: testCase.requirementIds,
      preconditions: testCase.preconditions,
      testData: testCase.testData,
      steps: testCase.steps.map((step) => step.action),
      expectedResults: testCase.expectedResults.map((expected, index) => ({ index, description: expected.description })),
    },
    availableElements: context.elements.map((element) => ({
      logicalId: element.logicalId,
      role: element.role,
      accessibleName: element.accessibleName,
    })),
    knownPages: context.pages.map((page) => page.urlPattern),
    baseUrl: context.baseUrl,
  };
  return JSON.stringify(material);
}

const SYSTEM_PROMPT =
  "You are a QA test automation engineer. Translate the given approved test case into Playwright IR steps. " +
  "RULES (hard constraints): " +
  "(1) Only reference elements from availableElements (logicalId) — never invent elements. " +
  "(2) Fill values must come from the case testData (use the exact value, or a {{template}} reference). " +
  "(3) Navigate targets must be the baseUrl, a relative path, or one of knownPages. " +
  "(4) Map EVERY expected result (by index) to exactly one assertion check; the builder attaches provenance " +
  "from the case — you only choose target/check/expected. Do not weaken expectations. " +
  "(5) First step is usually a navigate to the page under test. " +
  "Return {\"steps\": [...], \"assertions\": [...], \"justification\": \"brief decision rationale\"}.";

export async function interpretWithAi(
  testCase: CaseLike,
  context: BuildContext,
  options: InterpretOptions,
): Promise<InterpretResult | null> {
  if (options.chat === undefined) return null;
  let data: unknown;
  try {
    const result = await options.chat.chat({
      task: "builder.interpret-case",
      role: "reasoning",
      ...(options.correlationId !== undefined ? { correlationId: options.correlationId } : {}),
      ...(options.jobId !== undefined ? { jobId: options.jobId } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: interpretationPrompt(testCase, context) },
      ],
      structured: { zod: interpretationSchema, name: "case_interpretation" },
    });
    data = result.data;
  } catch {
    return null; // degradation: caller falls back to deterministic interpretation
  }

  const parsed = interpretationSchema.safeParse(data);
  if (!parsed.success) return null;
  const validated = validateInterpretation(parsed.data, testCase, context);
  if (validated === null) return null;
  return {
    steps: validated.payload.steps as Step[],
    assertions: validated.payload.assertions,
    justification: parsed.data.justification ?? null,
    diagnostics: validated.diagnostics,
    source: "ai",
  };
}

// ---------------------------------------------------------------------------
// Deterministic interpretation (known designer templates)
// ---------------------------------------------------------------------------

/** EP template produced by the designer: `Enter {value} in "{name}" and submit the form.` */
const EP_STEP_PATTERN = /^Enter (.+) in "(.+)" and submit the form\.$/;
const SUBMIT_NAME_PATTERN = /^(submit|sign in|save|send|confirm|create|add|ok)$/i;
const REJECTION_PATTERN = /reject|invalid|error|validation|must|fail/i;

function findElementByName(context: BuildContext, name: string): string | null {
  const normalized = name.trim().toLowerCase();
  const matches = context.elements.filter(
    (element) =>
      element.accessibleName?.trim().toLowerCase() === normalized ||
      element.description?.trim().toLowerCase() === normalized ||
      element.logicalId.toLowerCase() === normalized,
  );
  // Never auto-pick an ambiguous candidate (strict locator policy spirit).
  return matches.length === 1 ? matches[0]!.logicalId : null;
}

function findSubmitElement(context: BuildContext): string | null {
  const buttons = context.elements.filter((element) => element.role === "button");
  const matches = buttons.filter((element) => {
    const name = element.accessibleName ?? element.description ?? "";
    return SUBMIT_NAME_PATTERN.test(name.trim());
  });
  return matches.length === 1 ? matches[0]!.logicalId : null;
}

function findAlertElement(context: BuildContext): string | null {
  const alerts = context.elements.filter(
    (element) =>
      element.role === "alert" ||
      /error/i.test(element.accessibleName ?? "") ||
      /error/i.test(element.logicalId),
  );
  return alerts.length === 1 ? alerts[0]!.logicalId : null;
}

/**
 * Deterministic interpretation of designer-generated cases:
 * - EP steps ("Enter X in \"Y\" and submit the form.") → fill + submit click.
 * - Rejection expected results → alert element visible assertion.
 * Anything else is reported as not interpretable (missing knowledge).
 */
export function interpretDeterministically(testCase: CaseLike, context: BuildContext): InterpretResult | null {
  const diagnostics: string[] = [];
  const steps: Step[] = [];
  const knownElements = new Set(context.elements.map((element) => element.logicalId));
  const caseValues = collectCaseValues(testCase);

  for (const step of testCase.steps) {
    const match = EP_STEP_PATTERN.exec(step.action.trim());
    if (match === null) {
      diagnostics.push(`step "${step.action}" does not match any known deterministic template`);
      return null;
    }
    const [, value, name] = match;
    const elementId = findElementByName(context, name!);
    if (elementId === null || !knownElements.has(elementId)) {
      diagnostics.push(`cannot resolve the element named "${name}" in the registry (ambiguous or missing)`);
      return null;
    }
    if (!caseValues.has(value!)) {
      diagnostics.push(`value "${value}" does not come from the case test data`);
      return null;
    }
    steps.push({ kind: "fill", element: elementId, value: value! });
    const submitId = findSubmitElement(context);
    if (submitId === null) {
      diagnostics.push("cannot determine the form submit element (ambiguous or missing)");
      return null;
    }
    // Avoid repeating an identical consecutive submit click.
    const previous = steps.at(-1);
    if (!(previous !== undefined && previous.kind === "click" && previous.element === submitId)) {
      steps.push({ kind: "click", element: submitId });
    }
  }

  // Expected results → assertions (rejection → alert visible).
  const assertions: InterpretationPayload["assertions"] = [];
  const alertId = findAlertElement(context);
  for (let index = 0; index < testCase.expectedResults.length; index++) {
    const expected = testCase.expectedResults[index]!;
    if (REJECTION_PATTERN.test(expected.description)) {
      if (alertId === null) {
        diagnostics.push(`expected result ${index} needs an error/alert element that is not registered`);
        return null;
      }
      assertions.push({ expectedIndex: index, target: { element: alertId }, check: "visible" });
      continue;
    }
    diagnostics.push(`expected result ${index} ("${expected.description}") has no deterministic assertion mapping`);
    return null;
  }

  return { steps, assertions, justification: "Deterministic EP template interpretation", diagnostics, source: "deterministic" };
}

/**
 * Full interpretation: AI first (when provided), deterministic fallback.
 * Returns null when neither path can interpret the case.
 */
export async function interpretCase(
  testCase: CaseLike,
  context: BuildContext,
  options: InterpretOptions = {},
): Promise<InterpretResult | null> {
  const ai = await interpretWithAi(testCase, context, options);
  if (ai !== null) return ai;
  return interpretDeterministically(testCase, context);
}

export { templateRefIdentifier };
