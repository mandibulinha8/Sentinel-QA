import { parseTestIr, type Step, type TestIr } from "@sentinelqa/ir";
import type {
  BuiltTest,
  BuildContext,
  CorrectionAttempt,
  InterpretationPayload,
} from "./contracts.js";
import { type CaseLike, type InterpretResult, templateRefIdentifier } from "./interpret.js";

/**
 * Test IR assembly (instructions §13.5–13.6): deterministic combination of
 * the case + the interpretation into a validated TestIr document.
 *
 * Hard constraints enforced here:
 * - Assertion provenance and description ALWAYS come from the case's expected
 *   results (never from the AI mapping, which only selects target/check).
 * - Test data provenance: matrix mode derives rows from the case testData.
 */

export interface AssembleOptions {
  /** Suite folder name (IR suite naming rules). */
  suite?: string;
  /** Prepend a navigate step to this URL when the interpretation has none. */
  startUrl?: string;
  correlationId?: string;
}

const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function safeTestId(caseId: string): string {
  const sanitized = caseId.replace(/[^A-Za-z0-9._-]/g, "-");
  return /^[A-Za-z0-9]/.test(sanitized) ? sanitized : `T-${sanitized}`;
}

function provenanceSourceOf(source: string): "observed" | "inferred" | "documented" | "approved" {
  switch (source) {
    case "observed":
    case "inferred":
    case "documented":
    case "approved":
      return source;
    default:
      // Unknown provenance is treated as the weakest source: pending approval.
      return "inferred";
  }
}

/** Builds the assert step for one expected result + its AI-proposed mapping. */
function assembleAssert(
  expected: CaseLike["expectedResults"][number],
  expectedIndex: number,
  assertion: InterpretationPayload["assertions"][number],
): Step {
  return {
    kind: "assert",
    target: assertion.target,
    check: assertion.check,
    ...(assertion.expected !== undefined ? { expected: assertion.expected } : {}),
    ...(assertion.attributeName !== undefined ? { attributeName: assertion.attributeName } : {}),
    ...(assertion.timeoutMs !== undefined ? { timeoutMs: assertion.timeoutMs } : {}),
    description: expected.description,
    provenance: {
      source: provenanceSourceOf(expected.provenance.source),
      ...(expected.provenance.ref !== undefined ? { ref: expected.provenance.ref } : {}),
      ...(expected.provenance.note !== undefined ? { note: expected.provenance.note } : {}),
    },
  };
}

/**
 * Assembles the Test IR for one case. Throws when the assembled document is
 * structurally invalid (a generator bug must never slip through).
 */
export function assembleTest(
  testCase: CaseLike,
  interpretation: InterpretResult,
  context: BuildContext,
  options: AssembleOptions = {},
): BuiltTest {
  // -- Data: single row inlined via literal fills; multiple rows → matrix ----
  const rows = testCase.testData;
  let matrix: Array<Record<string, unknown>> | undefined;
  let data: Record<string, unknown> = {};
  if (rows.length > 1) {
    matrix = rows.map((row) => {
      const mapped: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(row)) mapped[templateRefIdentifier(key)] = value;
      return mapped;
    });
  } else if (rows.length === 1) {
    data = { ...rows[0] };
  }

  // -- Steps: interpretation + assertions + optional leading navigate --------
  const steps: Step[] = [...interpretation.steps];
  const first = steps[0];
  if ((first === undefined || first.kind !== "navigate") && options.startUrl !== undefined) {
    steps.unshift({ kind: "navigate", target: options.startUrl });
  }
  const sortedAssertions = [...interpretation.assertions].sort((a, b) => a.expectedIndex - b.expectedIndex);
  for (const assertion of sortedAssertions) {
    steps.push(assembleAssert(testCase.expectedResults[assertion.expectedIndex]!, assertion.expectedIndex, assertion));
  }

  const id = safeTestId(testCase.id);
  const candidate = {
    schemaVersion: "1" as const,
    id,
    name: testCase.title,
    suite: options.suite ?? "built",
    testCaseId: testCase.id,
    requirements: testCase.requirementIds,
    priority: testCase.priority,
    tags: [],
    oracleMode: testCase.oracleMode,
    variables: {},
    data,
    ...(matrix !== undefined ? { matrix } : {}),
    setup: [],
    steps,
    teardown: [],
    metadata: {
      generatedBy: "ai" as const,
      ...(options.correlationId !== undefined ? { correlationId: options.correlationId } : {}),
      confidence: testCase.confidence,
      notes: `Interpretation: ${interpretation.justification ?? "unspecified"}`,
    },
  };

  // Schema validation (throws ValidationError on structural problems).
  const ir = parseTestIr(candidate);
  void context; // context is consumed during interpretation/assembly validation

  return {
    testCaseId: testCase.id,
    ir,
    interpretationSource: interpretation.source,
    justification: interpretation.justification,
    diagnostics: interpretation.diagnostics,
  };
}

export { DOCUMENT_ID };
export type { CorrectionAttempt };
