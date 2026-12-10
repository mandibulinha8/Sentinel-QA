import type { DatabaseSync } from "node:sqlite";
import { ValidationError } from "@sentinelqa/core";
import type { AiService } from "@sentinelqa/ai";
import { BrowserEngine } from "@sentinelqa/browser";
import { createPrioritizer, createPurposeInferrer, explore } from "@sentinelqa/explorer";
import { createKbRepository } from "@sentinelqa/kb";
import type { JobManager } from "@sentinelqa/runtime";
import { z } from "zod";

/**
 * The "explore" job handler: runs the hybrid explorer against a real browser
 * and persists everything into the project's knowledge graph. AI reasoning
 * (prioritization, purpose inference) is wired only when an AiService is
 * available — exploration itself is deterministic and works without any model.
 */

export const explorationParamsSchema = z.object({
  startUrl: z.string().min(1),
  maxActions: z.number().int().positive().max(500).optional(),
  maxStates: z.number().int().positive().max(200).optional(),
  maxDurationMs: z.number().int().positive().optional(),
  settleMs: z.number().int().min(0).max(5_000).optional(),
});
export type ExplorationParams = z.infer<typeof explorationParamsSchema>;

export interface ExplorationJobDeps {
  db: DatabaseSync;
  /** When present, AI reasoning enhances exploration (never required). */
  aiService?: AiService;
  headless?: boolean;
  artifactsDir?: string;
}

export function registerExplorationHandler(manager: JobManager, deps: ExplorationJobDeps): void {
  manager.registerHandler("explore", async (ctx) => {
    const parsed = explorationParamsSchema.safeParse(ctx.params);
    if (!parsed.success) {
      const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").join(", ");
      throw new ValidationError(`Invalid exploration parameters (missing/invalid: ${paths})`);
    }
    if (ctx.projectId === null) {
      throw new ValidationError("Exploration jobs require a projectId");
    }
    const params = parsed.data;
    const kb = createKbRepository(deps.db);

    const engine = await BrowserEngine.create({
      headless: deps.headless ?? true,
      ...(deps.artifactsDir !== undefined ? { artifactsDir: deps.artifactsDir } : {}),
    });
    const session = await engine.newSession();
    try {
      ctx.log.info({ startUrl: params.startUrl }, "exploration job started");
      const result = await explore(session, kb, {
        projectId: ctx.projectId,
        startUrl: params.startUrl,
        budget: {
          ...(params.maxActions !== undefined ? { maxActions: params.maxActions } : {}),
          ...(params.maxStates !== undefined ? { maxStates: params.maxStates } : {}),
          ...(params.maxDurationMs !== undefined ? { maxDurationMs: params.maxDurationMs } : {}),
        },
        ...(params.settleMs !== undefined ? { settleMs: params.settleMs } : {}),
        ...(deps.aiService !== undefined
          ? {
              prioritize: createPrioritizer({
                ai: deps.aiService,
                correlationId: ctx.correlationId,
                jobId: ctx.jobId,
              }),
              inferPurpose: createPurposeInferrer({
                ai: deps.aiService,
                correlationId: ctx.correlationId,
                jobId: ctx.jobId,
              }),
            }
          : {}),
        control: { checkpoint: () => ctx.checkpoint() },
        onEvent: (event) => {
          if (event.type === "action") ctx.useActions();
          ctx.report({ exploration: event });
        },
      });
      ctx.log.info(result, "exploration job finished");
      ctx.report({ exploration: { finished: true, result } });
    } finally {
      await session.close().catch(() => undefined);
      await engine.close().catch(() => undefined);
    }
  });
}
