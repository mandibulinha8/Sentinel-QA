import type { DatabaseSync } from "node:sqlite";
import { ValidationError } from "@sentinelqa/core";
import type { AiService } from "@sentinelqa/ai";
import { createDesignRepository } from "@sentinelqa/db";
import { designTestCases, normalizeInput, type DesignInput } from "@sentinelqa/designer";
import type { JobManager } from "@sentinelqa/runtime";
import { z } from "zod";

/**
 * The "design" job handler (instructions §8, Phase 5): ingests requirements/
 * documents/bugs/flows, runs the designer pipeline (optional AI model
 * extraction + deterministic techniques) and persists requirements and test
 * cases with their approval lifecycle. AI is optional: without a provider the
 * pipeline still generates cases from the manual input (CI-reproducible).
 */

export const designParamsSchema = z.object({
  input: z
    .object({
      requirements: z
        .array(
          z.object({
            id: z.string().min(1),
            title: z.string().min(1),
            description: z.string().min(1),
            source: z.enum(["story", "acceptance_criteria", "functional", "documentation", "api_spec", "qa_instruction", "bug"]),
          }),
        )
        .default([]),
      documents: z.array(z.object({ title: z.string().min(1), content: z.string().min(1) })).default([]),
      bugs: z.array(z.object({ id: z.string().min(1), title: z.string().min(1), description: z.string().min(1) })).default([]),
      discoveredFlows: z
        .array(z.object({ id: z.string().min(1), name: z.string().min(1), steps: z.array(z.string().min(1)).min(1) }))
        .default([]),
      qaInstructions: z.string().optional(),
      parameters: z.array(z.unknown()).default([]),
    })
    .optional(),
  /** Techniques to apply (default: all applicable). */
  techniques: z
    .array(
      z.enum([
        "equivalence_partitioning",
        "boundary_value_analysis",
        "decision_table",
        "state_transition",
        "pairwise",
        "model_based",
        "negative_testing",
        "risk_based",
        "scenario",
      ]),
    )
    .optional(),
  /** Pairwise case cap. */
  maxPairwiseCases: z.number().int().positive().max(200).optional(),
  /** First case number (ids TC-<start>…). */
  startCaseNumber: z.number().int().positive().optional(),
});
export type DesignParams = z.infer<typeof designParamsSchema>;

export interface DesignJobDeps {
  db: DatabaseSync;
  /** When present, AI extraction enriches the parameter model (never required). */
  aiService?: AiService;
}

export function registerDesignHandler(manager: JobManager, deps: DesignJobDeps): void {
  manager.registerHandler("design", async (ctx) => {
    const parsed = designParamsSchema.safeParse(ctx.params);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid design parameters (missing/invalid: ${paths})`);
    }
    if (ctx.projectId === null) {
      throw new ValidationError("Design jobs require a projectId");
    }
    const params = parsed.data;
    const projectId = ctx.projectId;
    const design = createDesignRepository(deps.db);

    // Normalize through the designer schema (defaults applied, shape validated).
    const input = normalizeInput(params.input ?? {});
    ctx.checkpoint();

    // Persist ingested requirements (traceability anchors).
    for (const requirement of input.requirements) {
      design.upsertRequirement({
        projectId,
        id: requirement.id,
        title: requirement.title,
        description: requirement.description,
        source: requirement.source,
      });
    }

    ctx.report({ design: { phase: "generating", requirementCount: input.requirements.length } });

    const result = await designTestCases(input, {
      ...(deps.aiService !== undefined
        ? {
            ai: {
              chat: deps.aiService,
              ...(ctx.correlationId !== undefined ? { correlationId: ctx.correlationId } : {}),
              jobId: ctx.jobId,
            },
          }
        : {}),
      ...(params.techniques !== undefined ? { techniques: params.techniques } : {}),
      ...(params.maxPairwiseCases !== undefined ? { maxPairwiseCases: params.maxPairwiseCases } : {}),
      ...(params.startCaseNumber !== undefined ? { startCaseNumber: params.startCaseNumber } : {}),
    });

    ctx.checkpoint();

    // Persist generated cases (content changes reset approval to pending).
    for (const testCase of result.cases) {
      design.upsertTestCase({ projectId, id: testCase.id, title: testCase.title, testCase });
    }

    ctx.report({
      design: {
        phase: "finished",
        modelSource: result.modelSource,
        caseCount: result.cases.length,
        analysis: result.analysis,
        diagnostics: result.diagnostics,
        cases: result.cases,
      },
    });
    ctx.log.info(
      { cases: result.cases.length, modelSource: result.modelSource, duplicates: result.analysis.duplicates.length },
      "design job finished",
    );
  });
}
