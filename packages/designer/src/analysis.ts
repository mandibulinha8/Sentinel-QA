import {
  designInputSchema,
  type DesignAnalysis,
  type DesignInput,
  type DesignModel,
  type DesignResult,
  type Requirement,
  type TestCase,
  testCaseSchema,
  type TestingTechnique,
} from "./contracts.js";

/**
 * Redundancy + coverage analysis (instructions §8): duplicate/overlapping
 * cases and requirements without (or with fragile) coverage.
 */

function normalizeValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value).trim().toLowerCase();
}

function signatureOf(testCase: TestCase): string {
  const data = testCase.testData
    .map((row) =>
      Object.entries(row)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}=${normalizeValue(value)}`)
        .join("&"),
    )
    .sort()
    .join("|");
  return JSON.stringify({
    technique: testCase.technique,
    requirements: [...testCase.requirementIds].sort(),
    data,
    expected: testCase.expectedResults.map((expected) => expected.description).sort(),
  });
}

export function analyzeDesign(
  cases: readonly TestCase[],
  requirements: readonly Requirement[],
): DesignAnalysis {
  // Duplicate groups: identical (technique, requirements, data, expected).
  const bySignature = new Map<string, TestCase[]>();
  for (const testCase of cases) {
    const signature = signatureOf(testCase);
    const group = bySignature.get(signature);
    if (group === undefined) bySignature.set(signature, [testCase]);
    else group.push(testCase);
  }
  const duplicates = [...bySignature.values()]
    .filter((group) => group.length >= 2)
    .map((group) => group.map((testCase) => testCase.id));

  // Coverage per requirement.
  const coverage = new Map<string, number>();
  for (const testCase of cases) {
    for (const requirementId of testCase.requirementIds) {
      coverage.set(requirementId, (coverage.get(requirementId) ?? 0) + 1);
    }
  }
  const uncoveredRequirements = requirements
    .map((requirement) => requirement.id)
    .filter((requirementId) => (coverage.get(requirementId) ?? 0) === 0);
  const singleCoverage = requirements
    .map((requirement) => requirement.id)
    .filter((requirementId) => coverage.get(requirementId) === 1);

  return { duplicates, uncoveredRequirements, singleCoverage };
}

/** Validates a full case list (used by persistence layers). */
export function validateCases(cases: readonly unknown[]): TestCase[] {
  return cases.map((testCase) => testCaseSchema.parse(testCase));
}

/** Normalizes + validates designer input. */
export function normalizeInput(raw: unknown): DesignInput {
  return designInputSchema.parse(raw);
}
