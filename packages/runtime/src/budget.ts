import { BudgetExceededError } from "@sentinelqa/core";
import type { JobKind } from "@sentinelqa/core";

/** Per-job budgets (ADR-0007 #5: bounded work, clean exhaustion). */

export interface JobBudget {
  maxActions: number;
  maxMinutes: number;
  maxTokens: number;
  maxDepth: number;
}

export type JobBudgetInput = Partial<JobBudget>;

export const DEFAULT_JOB_BUDGETS: JobBudget = {
  maxActions: 200,
  maxMinutes: 30,
  maxTokens: 200_000,
  maxDepth: 10,
};

export function resolveBudget(input: JobBudgetInput | undefined, defaults: JobBudget = DEFAULT_JOB_BUDGETS): JobBudget {
  return {
    maxActions: input?.maxActions ?? defaults.maxActions,
    maxMinutes: input?.maxMinutes ?? defaults.maxMinutes,
    maxTokens: input?.maxTokens ?? defaults.maxTokens,
    maxDepth: input?.maxDepth ?? defaults.maxDepth,
  };
}

/** Mutable counters tracked by the job context; exhaustion throws. */
export class BudgetTracker {
  #actions = 0;
  #tokens = 0;

  constructor(
    readonly budget: JobBudget,
    private readonly startedMs: number,
    private readonly correlationId: string | undefined,
  ) {}

  useActions(count = 1): void {
    this.#actions += count;
    if (this.#actions > this.budget.maxActions) {
      throw new BudgetExceededError(`Job exceeded maxActions (${this.budget.maxActions})`, {
        correlationId: this.correlationId,
        details: { actions: this.#actions },
      });
    }
  }

  useTokens(count: number): void {
    this.#tokens += count;
    if (this.#tokens > this.budget.maxTokens) {
      throw new BudgetExceededError(`Job exceeded maxTokens (${this.budget.maxTokens})`, {
        correlationId: this.correlationId,
        details: { tokens: this.#tokens },
      });
    }
  }

  checkElapsed(): void {
    const elapsedMinutes = (Date.now() - this.startedMs) / 60_000;
    if (elapsedMinutes > this.budget.maxMinutes) {
      throw new BudgetExceededError(`Job exceeded maxMinutes (${this.budget.maxMinutes})`, {
        correlationId: this.correlationId,
        details: { elapsedMinutes: Math.round(elapsedMinutes * 100) / 100 },
      });
    }
  }

  get actions(): number {
    return this.#actions;
  }

  get tokens(): number {
    return this.#tokens;
  }

  get elapsedMs(): number {
    return Date.now() - this.startedMs;
  }
}

/** Job kinds supported by this process (handler registration is explicit). */
export type { JobKind };