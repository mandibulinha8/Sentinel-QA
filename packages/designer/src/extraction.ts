import type { AiService } from "@sentinelqa/ai";
import { z } from "zod";
import type { DesignInput, DesignModel, Requirement } from "./contracts.js";

/**
 * AI extraction for the designer (instructions §8): the model identifies
 * parameters, constraints, risks and business rules in the ingested inputs.
 *
 * Defense in depth (§19, ADR-0007): the model NEVER decides what gets tested
 * — it only enriches the parameter model. Its output is Zod-validated and
 * filtered against the known requirement ids; every failure degrades to an
 * empty model so the deterministic techniques still run on manual input.
 */

export interface ExtractorOptions {
  /** Minimal chat surface (real AiService or a simulated stub in CI). */
  chat: Pick<AiService, "chat">;
  correlationId?: string;
  jobId?: string;
  /** Abort signal forwarded to the provider (job cancellation). */
  signal?: AbortSignal;
}

const extractedModelSchema = z.object({
  parameters: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        kind: z.enum(["text", "email", "number", "boolean", "enum", "date"]),
        requirementIds: z.array(z.string().min(1)).default([]),
        partitions: z
          .array(
            z.object({
              id: z.string().min(1),
              label: z.string().min(1),
              description: z.string().optional(),
              exampleValues: z.array(z.string().min(1)).min(1),
              valid: z.boolean().default(true),
            }),
          )
          .default([]),
        numericRange: z
          .object({ min: z.number(), max: z.number(), unit: z.string().optional() })
          .optional(),
        enumValues: z.array(z.string().min(1)).default([]),
        rules: z.array(z.string().min(1)).default([]),
        risk: z.enum(["low", "medium", "high", "critical"]).default("medium"),
      }),
    )
    .default([]),
  rules: z
    .array(
      z.object({
        id: z.string().min(1),
        description: z.string().min(1),
        requirementIds: z.array(z.string().min(1)).default([]),
        parameterIds: z.array(z.string().min(1)).default([]),
      }),
    )
    .default([]),
  risks: z
    .array(
      z.object({
        description: z.string().min(1),
        requirementIds: z.array(z.string().min(1)).default([]),
        severity: z.enum(["low", "medium", "high", "critical"]),
      }),
    )
    .default([]),
  decisionTables: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        conditions: z.array(z.string().min(1)).min(1),
        rules: z
          .array(
            z.object({
              values: z.array(z.string().min(1)),
              outcome: z.string().min(1),
            }),
          )
          .min(1),
        requirementIds: z.array(z.string().min(1)).default([]),
      }),
    )
    .default([]),
  stateMachines: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string().min(1),
        initial: z.string().min(1),
        states: z.array(z.string().min(1)).min(1),
        transitions: z
          .array(
            z.object({
              from: z.string().min(1),
              to: z.string().min(1),
              trigger: z.string().min(1),
            }),
          )
          .min(1),
        requirementIds: z.array(z.string().min(1)).default([]),
      }),
    )
    .default([]),
});

/**
 * Extracts the design model from the input documents. Returns null when the
 * AI is unavailable or answers something unusable — callers degrade to the
 * manual model (possibly empty) instead of failing.
 */
export async function extractDesignModel(
  input: DesignInput,
  options: ExtractorOptions,
): Promise<DesignModel | null> {
  const knownRequirementIds = new Set(input.requirements.map((requirement) => requirement.id));
  const knownParameterIds = new Set(input.parameters.map((parameter) => parameter.id));

  // Keep the prompt bounded: requirements + documents + instructions.
  const material = {
    requirements: input.requirements,
    documents: input.documents,
    bugs: input.bugs,
    ...(input.qaInstructions !== undefined ? { qaInstructions: input.qaInstructions } : {}),
  };

  let data: unknown;
  try {
    const result = await options.chat.chat({
      task: "design.extract-model",
      role: "reasoning",
      ...(options.correlationId !== undefined ? { correlationId: options.correlationId } : {}),
      ...(options.jobId !== undefined ? { jobId: options.jobId } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      messages: [
        {
          role: "system",
          content:
            "You are a QA test designer assistant. From the given requirements, documents and bugs, extract " +
            "a test design model: {\"parameters\": [...], \"rules\": [...], \"risks\": [...], \"decisionTables\": [...]}. " +
            "Parameters describe input fields (id, name, kind, partitions with exampleValues and valid flag, " +
            "numericRange, enumValues, risk). Rules are business rules. Risks are areas likely to fail. " +
            "Decision tables capture condition→outcome logic. Only reference requirement ids that exist in the " +
            "input. Base everything ONLY on the given material — never invent requirements or expected results.",
        },
        { role: "user", content: JSON.stringify(material) },
      ],
      structured: { zod: extractedModelSchema, name: "design_model" },
    });
    data = result.data;
  } catch {
    return null; // degradation: the deterministic core continues without AI
  }

  const parsed = extractedModelSchema.safeParse(data);
  if (!parsed.success) return null;
  const model = parsed.data;

  // Filter invented references against the known id sets (§19).
  const filterRefs = (ids: string[]): string[] => ids.filter((id) => knownRequirementIds.has(id));
  for (const parameter of model.parameters) {
    parameter.requirementIds = filterRefs(parameter.requirementIds);
  }
  for (const rule of model.rules) {
    rule.requirementIds = filterRefs(rule.requirementIds);
    rule.parameterIds = rule.parameterIds.filter((id) => knownParameterIds.has(id) || model.parameters.some((parameter) => parameter.id === id));
  }
  for (const risk of model.risks) {
    risk.requirementIds = filterRefs(risk.requirementIds);
  }
  for (const table of model.decisionTables) {
    table.requirementIds = filterRefs(table.requirementIds);
    // Rows must have exactly one value per condition.
    table.rules = table.rules.filter((rule) => rule.values.length === table.conditions.length);
  }
  for (const machine of model.stateMachines) {
    machine.requirementIds = filterRefs(machine.requirementIds);
    // Transitions must reference declared states; initial must be declared.
    const states = new Set(machine.states);
    machine.transitions = machine.transitions.filter(
      (transition) => states.has(transition.from) && states.has(transition.to),
    );
    if (!states.has(machine.initial)) machine.states = [machine.initial, ...machine.states];
  }

  // Drop parameters referencing nothing useful (no partitions, no range, no
  // enum values): they cannot feed any deterministic technique.
  model.parameters = model.parameters.filter(
    (parameter) =>
      parameter.partitions.length > 0 || parameter.numericRange !== undefined || parameter.enumValues.length > 0,
  );

  // An extraction that produced nothing useful is treated as a failure: the
  // pipeline degrades to the manual model instead of claiming "ai" source.
  const empty =
    model.parameters.length === 0 &&
    model.rules.length === 0 &&
    model.risks.length === 0 &&
    model.decisionTables.length === 0;
  return empty ? null : (model as DesignModel);
}

/** Merges the AI-extracted model with the manually provided one (manual wins). */
export function mergeModels(manual: DesignModel, extracted: DesignModel | null): DesignModel {
  if (extracted === null) return manual;
  const manualParameterIds = new Set(manual.parameters.map((parameter) => parameter.id));
  return {
    parameters: [...manual.parameters, ...extracted.parameters.filter((parameter) => !manualParameterIds.has(parameter.id))],
    rules: [...manual.rules, ...extracted.rules],
    risks: [...manual.risks, ...extracted.risks],
    decisionTables: [...manual.decisionTables, ...extracted.decisionTables],
    stateMachines: [...manual.stateMachines, ...extracted.stateMachines],
  };
}

/** Convenience: requirements as plain text for prompt material. */
export function requirementsToText(requirements: readonly Requirement[]): string {
  return requirements.map((requirement) => `[${requirement.id}] ${requirement.title}: ${requirement.description}`).join("\n");
}
