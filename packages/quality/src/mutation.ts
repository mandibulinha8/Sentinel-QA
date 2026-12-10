import type { MutationOutcome, QualityCheck, SourceMutation } from "./contracts.js";

/**
 * Mutation testing (instructions §14): controlled alterations of the TARGET
 * application's behaviour (API responses/state via source edits) verify that
 * the test suite actually DETECTS incorrect behaviour — a suite that stays
 * green against a mutation proves nothing.
 *
 * Every mutation is applied, the suite is executed, and the source is always
 * restored (finally-guaranteed). Outcomes carry real evidence: which tests
 * failed against each mutation.
 */

export interface MutationTestInput {
  mutations: readonly SourceMutation[];
  /** Reads a file relative to the target app root. */
  readFile: (relativePath: string) => string;
  /** Writes a file relative to the target app root. */
  writeFile: (relativePath: string, content: string) => void;
  /** Executes the suite and returns the ids of FAILED tests (empty = green). */
  runSuite: () => Promise<string[]>;
  /**
   * Baseline failing tests (usually none). A mutation is only "detected"
   * when the suite fails tests that passed at baseline.
   */
  baselineFailures?: readonly string[];
}

/** Validates that a mutation's find string occurs EXACTLY once in the file. */
export function validateMutation(mutation: SourceMutation, content: string): { valid: boolean; reason: string } {
  const occurrences = content.split(mutation.find).length - 1;
  if (occurrences === 0) {
    return { valid: false, reason: `find string not present in ${mutation.file}` };
  }
  if (occurrences > 1) {
    return {
      valid: false,
      reason: `find string occurs ${occurrences} times in ${mutation.file} — mutations must be unambiguous`,
    };
  }
  if (mutation.find === mutation.replaceWith) {
    return { valid: false, reason: "mutation would not change behaviour (find === replaceWith)" };
  }
  return { valid: true, reason: "ok" };
}

/** Applies a mutation to file content (pure). */
export function applyMutation(content: string, mutation: SourceMutation): string {
  return content.replace(mutation.find, mutation.replaceWith);
}

/**
 * Runs the mutation loop. Each mutation is applied to a copy of the file,
 * the suite runs, and the original content is restored in a finally block —
 * the target app is NEVER left mutated.
 */
export async function runMutationTests(input: MutationTestInput): Promise<MutationOutcome[]> {
  const baseline = new Set(input.baselineFailures ?? []);
  const outcomes: MutationOutcome[] = [];

  for (const mutation of input.mutations) {
    const original = input.readFile(mutation.file);
    const validation = validateMutation(mutation, original);
    if (!validation.valid) {
      outcomes.push({
        mutation,
        baselinePassed: baseline.size === 0,
        detected: false,
        detectedBy: [],
        applicationFailed: true,
      });
      continue;
    }

    let failures: string[] = [];
    try {
      input.writeFile(mutation.file, applyMutation(original, mutation));
      failures = await input.runSuite();
    } finally {
      // Always restore the pristine source.
      input.writeFile(mutation.file, original);
    }

    const detectedBy = failures.filter((testId) => !baseline.has(testId));
    outcomes.push({
      mutation,
      baselinePassed: baseline.size === 0,
      detected: detectedBy.length > 0,
      detectedBy,
      applicationFailed: false,
    });
  }

  return outcomes;
}

/** Aggregated mutation check for the suite report. */
export function analyzeMutations(outcomes: readonly MutationOutcome[]): QualityCheck[] {
  const undetected = outcomes.filter((outcome) => !outcome.applicationFailed && !outcome.detected);
  const failedApplications = outcomes.filter((outcome) => outcome.applicationFailed);
  const detected = outcomes.filter((outcome) => outcome.detected);

  const detailParts: string[] = [];
  detailParts.push(`${detected.length}/${outcomes.length} mutation(s) detected by the suite`);
  if (undetected.length > 0) {
    detailParts.push(`UNDETECTED: ${undetected.map((o) => o.mutation.id).join(", ")} — the suite missed incorrect behaviour`);
  }
  if (failedApplications.length > 0) {
    detailParts.push(`unapplied: ${failedApplications.map((o) => o.mutation.id).join(", ")}`);
  }

  const status = undetected.length > 0 ? "fail" : detected.length === outcomes.length ? "pass" : "warn";
  return [
    {
      id: "mutation-detection",
      category: "mutation",
      name: "Suite detects controlled behavioural mutations",
      status,
      detail: detailParts.join("; "),
      testIds: undetected.flatMap((o) => o.detectedBy),
      evidence: outcomes,
    },
  ];
}
