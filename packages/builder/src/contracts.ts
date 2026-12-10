import { z } from "zod";
import type { Step, TestIr } from "@sentinelqa/ir";

/**
 * AI Test Builder contracts (instructions §13).
 *
 * The builder turns APPROVED test cases into executable Test IR. The hard
 * constraint of the whole module: assertions and expected results are never
 * modified to make a test pass — corrections are bounded to implementation
 * details (timeouts) and every correction is recorded with its justification.
 */

// ---------------------------------------------------------------------------
// Knowledge context (retrieval inputs, §13.1)
// ---------------------------------------------------------------------------

/** Element summary available to the builder (Element Registry subset). */
export interface BuildElementInfo {
  logicalId: string;
  role: string | null;
  accessibleName: string | null;
  description: string | null;
}

/** Page known to the Knowledge Graph. */
export interface BuildPageInfo {
  /** URL pattern as stored in the KB (absolute or relative). */
  urlPattern: string;
  name: string;
}

/** Requirement summary for prompt context. */
export interface BuildRequirementInfo {
  id: string;
  title: string;
  description: string;
}

/** Everything the builder retrieves from the project before building. */
export interface BuildContext {
  /** Base URL of the target application. */
  baseUrl: string;
  elements: BuildElementInfo[];
  pages: BuildPageInfo[];
  requirements: BuildRequirementInfo[];
}

// ---------------------------------------------------------------------------
// Failure classification (§13.9: automation errors ≠ functional bugs)
// ---------------------------------------------------------------------------

export const FAILURE_CATEGORIES = [
  "functional_regression",
  "locator_changed",
  "timing",
  "test_data",
  "environment",
  "automation_error",
  "unknown",
] as const;
export type FailureCategory = (typeof FAILURE_CATEGORIES)[number];

/** Which parts of the generated test a failure touches (evidence). */
export interface FailureEvidence {
  /** Test IR id of the failed test. */
  testId: string;
  /** Raw error text from the runner (sanitized by the pipeline). */
  error: string;
  /** True when the failure happened inside an assertion evaluation. */
  assertionFailure: boolean;
  /** True when an element could not be located/resolved. */
  locatorFailure: boolean;
}

export interface ClassifiedFailure {
  evidence: FailureEvidence;
  category: FailureCategory;
  /** Human-readable justification of the classification. */
  explanation: string;
}

// ---------------------------------------------------------------------------
// Bounded correction (§13.10)
// ---------------------------------------------------------------------------

/** One field-level change applied by a correction attempt. */
export interface CorrectionChange {
  /** Dotted path of the changed field inside the test IR (e.g. "steps.3.timeoutMs"). */
  path: string;
  before: unknown;
  after: unknown;
}

export interface CorrectionAttempt {
  /** 1-based attempt counter. */
  attempt: number;
  category: FailureCategory;
  explanation: string;
  changes: CorrectionChange[];
  /** Outcome after re-execution (null while not yet re-run). */
  resolved: boolean | null;
}

/** Maximum correction attempts per test (bounded by design). */
export const MAX_CORRECTION_ATTEMPTS = 2;
/** Timeout ceiling a correction may raise a value to (ms). */
export const CORRECTION_TIMEOUT_CAP_MS = 30_000;

// ---------------------------------------------------------------------------
// Build results
// ---------------------------------------------------------------------------

export type InterpretationSource = "ai" | "deterministic";

/** Outcome of interpreting + assembling one test case. */
export interface BuiltTest {
  testCaseId: string;
  /** The assembled Test IR (validated against the IR schema). */
  ir: TestIr;
  /** How the case steps were interpreted. */
  interpretationSource: InterpretationSource;
  /** Structured justification from the interpreter (§17: decisions, not inner reasoning). */
  justification: string | null;
  diagnostics: string[];
}

/** A case that could not be built (missing knowledge, AI failure, ...). */
export interface UnbuiltCase {
  testCaseId: string;
  reason: string;
}

export interface BuildSummary {
  built: BuiltTest[];
  unbuilt: UnbuiltCase[];
  classifications: ClassifiedFailure[];
  corrections: CorrectionAttempt[];
  /** Quality evaluation of every built test (basic static checks, §13.11). */
  quality: QualityReport[];
}

// ---------------------------------------------------------------------------
// Quality (basic static evaluation; the full engine is phase 8)
// ---------------------------------------------------------------------------

export interface QualityIssue {
  testId: string;
  severity: "error" | "warning";
  message: string;
}

export interface QualityReport {
  testId: string;
  score: number; // 0..1
  issues: QualityIssue[];
}

// ---------------------------------------------------------------------------
// Zod schemas for the AI interpretation payload (defensive validation)
// ---------------------------------------------------------------------------

/**
 * The AI interpreter proposes ACTION steps and an assertion MAPPING; the
 * builder assembles the final assert steps deterministically (provenance and
 * descriptions always come from the case's expected results, never from AI).
 */
export const interpretationSchema = z.object({
  steps: z
    .array(
      z.object({
        kind: z.enum(["navigate", "fill", "click", "select", "check", "uncheck", "hover", "waitFor", "screenshot"]),
        /** navigate target: URL (absolute/relative) or KB page urlPattern. */
        target: z.string().min(1).optional(),
        /** Element logical id (must exist in the resolved element set). */
        element: z.string().min(1).optional(),
        value: z.string().optional(),
        /** waitFor state. */
        state: z.enum(["visible", "hidden", "attached", "detached", "enabled", "disabled"]).optional(),
        text: z.string().min(1).optional(),
        timeoutMs: z.number().int().positive().optional(),
        name: z.string().min(1).optional(),
      }),
    )
    .min(1),
  /**
   * Assertion mapping: one entry per covered expected result. `expectedIndex`
   * references the case's expectedResults array; the builder takes target/check
   * from here but provenance/description from the case (immutable).
   */
  assertions: z.array(
    z.object({
      expectedIndex: z.number().int().min(0),
      target: z.union([
        z.object({ element: z.string().min(1) }).strict(),
        z.object({ url: z.literal(true) }).strict(),
        z.object({ title: z.literal(true) }).strict(),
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
      ]),
      expected: z.union([z.string(), z.number(), z.boolean()]).optional(),
      attributeName: z.string().min(1).optional(),
      timeoutMs: z.number().int().positive().optional(),
    }),
  ),
  /** Short structured justification of the interpretation decisions. */
  justification: z.string().min(1).optional(),
});
export type InterpretationPayload = z.infer<typeof interpretationSchema>;

export type { Step, TestIr };
