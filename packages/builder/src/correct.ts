import { parseTestIr, type Step, type TestIr } from "@sentinelqa/ir";
import {
  CORRECTION_TIMEOUT_CAP_MS,
  MAX_CORRECTION_ATTEMPTS,
  type ClassifiedFailure,
  type CorrectionAttempt,
  type CorrectionChange,
} from "./contracts.js";

/**
 * Bounded correction engine (instructions §13.10): fixes IMPLEMENTATION
 * problems within controlled limits — never expectations.
 *
 * Hard constraints (enforced by `assertCorrectionsSafe` and unit-tested):
 * - Only failures classified as `timing` are correctable.
 * - Only `timeoutMs` fields of `waitFor`/`assert` steps may change.
 * - Assertion semantics (target/check/expected/attributeName), provenance,
 *   descriptions, action steps, step order and test data are immutable.
 * - At most MAX_CORRECTION_ATTEMPTS attempts; timeouts capped at
 *   CORRECTION_TIMEOUT_CAP_MS. Every change is recorded with justification.
 */

/** Timeout applied when a step had none (doubled across attempts, capped). */
function timeoutForAttempt(attempt: number): number {
  const value = 7_000 * 2 ** attempt; // 14s, 28s, ...
  return Math.min(value, CORRECTION_TIMEOUT_CAP_MS);
}

function withTimeout(step: Step, timeoutMs: number): Step {
  switch (step.kind) {
    case "waitFor":
      return { ...step, timeoutMs };
    case "assert":
      return { ...step, timeoutMs };
    default:
      return step;
  }
}

function isCorrectable(step: Step): step is Extract<Step, { kind: "waitFor" | "assert" }> {
  return step.kind === "waitFor" || step.kind === "assert";
}

/**
 * Proposes a corrected IR for a timing failure. Returns null when the failure
 * is not correctable (anything other than timing) or when no step can take a
 * timeout adjustment.
 */
export function proposeCorrection(
  ir: TestIr,
  failure: ClassifiedFailure,
  attempt: number,
): { ir: TestIr; changes: CorrectionChange[]; explanation: string } | null {
  if (failure.category !== "timing") return null;
  if (attempt < 1 || attempt > MAX_CORRECTION_ATTEMPTS) return null;

  const timeoutMs = timeoutForAttempt(attempt);
  const changes: CorrectionChange[] = [];
  const steps = ir.steps.map((step, index) => {
    if (!isCorrectable(step)) return step;
    if (step.timeoutMs !== undefined && step.timeoutMs >= timeoutMs) return step;
    changes.push({ path: `steps.${index}.timeoutMs`, before: step.timeoutMs ?? null, after: timeoutMs });
    return withTimeout(step, timeoutMs);
  });
  if (changes.length === 0) return null;

  const candidate = { ...ir, steps };
  // Re-validate the corrected document (structure must stay valid).
  const corrected = parseTestIr(candidate);
  assertCorrectionsSafe(ir, corrected);
  return {
    ir: corrected,
    changes,
    explanation: `Timing failure: raised waitFor/assert timeouts to ${timeoutMs}ms (attempt ${attempt}/${MAX_CORRECTION_ATTEMPTS}). Assertions and expected results were NOT modified.`,
  };
}

/**
 * Verifies the correction invariant: comparing original vs corrected IR,
 * ONLY timeoutMs fields of waitFor/assert steps may differ. Throws when a
 * correction touched anything else (a generator bug must never slip through).
 */
export function assertCorrectionsSafe(original: TestIr, corrected: TestIr): void {
  if (original.steps.length !== corrected.steps.length) {
    throw new Error("Correction invariant violated: step count changed");
  }
  for (let index = 0; index < original.steps.length; index++) {
    const before = original.steps[index]!;
    const after = corrected.steps[index]!;
    if (before.kind !== after.kind) {
      throw new Error(`Correction invariant violated: step ${index} kind changed (${before.kind} → ${after.kind})`);
    }
    if (before.kind === "waitFor" || before.kind === "assert") {
      const { timeoutMs: _beforeTimeout, ...beforeRest } = before as Record<string, unknown>;
      const { timeoutMs: _afterTimeout, ...afterRest } = after as Record<string, unknown>;
      if (JSON.stringify(beforeRest) !== JSON.stringify(afterRest)) {
        throw new Error(`Correction invariant violated: step ${index} (${before.kind}) changed beyond timeoutMs`);
      }
      continue;
    }
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      throw new Error(`Correction invariant violated: non-correctable step ${index} (${before.kind}) changed`);
    }
  }
  // Everything outside steps must be identical too.
  const { steps: _originalSteps, ...originalMeta } = original;
  const { steps: _correctedSteps, ...correctedMeta } = corrected;
  if (JSON.stringify(originalMeta) !== JSON.stringify(correctedMeta)) {
    throw new Error("Correction invariant violated: test metadata/data changed");
  }
}

/** Builds the recorded attempt entry for a proposed (or re-run) correction. */
export function correctionAttempt(
  attempt: number,
  failure: ClassifiedFailure,
  changes: CorrectionChange[],
  explanation: string,
  resolved: boolean | null,
): CorrectionAttempt {
  return { attempt, category: failure.category, explanation, changes, resolved };
}

// ---------------------------------------------------------------------------
// Orchestration loop
// ---------------------------------------------------------------------------

export interface ExecutionOutcome {
  passed: boolean;
  /** Classifications of the failed tests of this execution. */
  failures: ClassifiedFailure[];
}

export interface CorrectionLoopOptions {
  /** Executes the (corrected) project: initial run + every re-run. */
  execute: (ir: TestIr) => Promise<ExecutionOutcome>;
}

export interface CorrectionLoopResult {
  /** Final IR (possibly corrected). */
  ir: TestIr;
  resolved: boolean;
  attempts: CorrectionAttempt[];
}

/**
 * Bounded correction loop: initial execution → while failing with
 * correctable (timing) failures and attempts remain: propose a timeout-only
 * correction, re-execute, record the attempt. Functional regressions and
 * locator changes are NEVER corrected (they are reported, not healed).
 */
export async function correctTestLoop(
  ir: TestIr,
  options: CorrectionLoopOptions,
): Promise<CorrectionLoopResult> {
  let current = ir;
  const attempts: CorrectionAttempt[] = [];
  let outcome = await options.execute(current);
  let resolved = outcome.passed;

  for (let attempt = 1; attempt <= MAX_CORRECTION_ATTEMPTS && !resolved; attempt++) {
    const correctable =
      outcome.failures.length > 0 && outcome.failures.every((failure) => failure.category === "timing");
    if (!correctable) break;
    const proposal = proposeCorrection(current, outcome.failures[0]!, attempt);
    if (proposal === null) break;
    current = proposal.ir;
    outcome = await options.execute(current);
    attempts.push(
      correctionAttempt(
        attempt,
        outcome.failures[0] ?? classifyTimingPlaceholder(),
        proposal.changes,
        proposal.explanation,
        outcome.passed,
      ),
    );
    resolved = outcome.passed;
  }

  return { ir: current, resolved, attempts };
}

/** Placeholder used when the last re-run passed (no failure left to cite). */
function classifyTimingPlaceholder(): ClassifiedFailure {
  return {
    evidence: { testId: "", error: "", assertionFailure: false, locatorFailure: false },
    category: "timing",
    explanation: "Timing failure (resolved by this correction).",
  };
}

export { MAX_CORRECTION_ATTEMPTS, CORRECTION_TIMEOUT_CAP_MS };
