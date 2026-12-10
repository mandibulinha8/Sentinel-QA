import type { RiskLevel, TestCase, TestingTechnique } from "./contracts.js";
import { testCaseSchema, type DesignInput, type DesignModel, type DesignResult } from "./contracts.js";
import { extractDesignModel, mergeModels, type ExtractorOptions } from "./extraction.js";
import { analyzeDesign, normalizeInput } from "./analysis.js";
import {
  applyRiskBasedPrioritization,
  boundaryValueAnalysis,
  bugRegressionSeeds,
  decisionTableTesting,
  discoveredFlowSeeds,
  equivalencePartitioning,
  pairwiseCombinations,
  stateTransitionTesting,
  type CaseSeed,
} from "./techniques.js";

/**
 * The designer pipeline (instructions §8): ingestion → (optional) AI model
 * extraction → deterministic technique application → structured test cases
 * with provenance → redundancy/coverage analysis.
 *
 * The AI only enriches the parameter model; case generation itself is pure
 * algorithm, reproducible in CI without any provider (SimulatedProvider or
 * manual input produce identical structures).
 */

export interface DesignOptions {
  /** AI extraction (chat surface). Omit for pure deterministic design. */
  ai?: ExtractorOptions;
  /** Manually provided model parts (merged with any AI extraction). */
  manualModel?: Partial<DesignModel>;
  /** Techniques to apply; default: all applicable to the available data. */
  techniques?: TestingTechnique[];
  /** Cap for pairwise combination cases (default 36). */
  maxPairwiseCases?: number;
  /** First case number (ids are TC-<start>, TC-<start+1>, …). */
  startCaseNumber?: number;
  correlationId?: string;
  jobId?: string;
  signal?: AbortSignal;
}

const EMPTY_MODEL: DesignModel = {
  parameters: [],
  rules: [],
  risks: [],
  decisionTables: [],
  stateMachines: [],
};

const PRIORITY_BY_RISK: Record<RiskLevel, TestCase["priority"]> = {
  low: "low",
  medium: "medium",
  high: "high",
  critical: "critical",
};

function caseId(number: number): string {
  return `TC-${String(number).padStart(3, "0")}`;
}

export async function designTestCases(rawInput: unknown, options: DesignOptions = {}): Promise<DesignResult> {
  const input = normalizeInput(rawInput);
  const diagnostics: string[] = [];

  // 1. Model: manual input + optional AI extraction (manual wins on merge).
  const manualModel: DesignModel = {
    ...EMPTY_MODEL,
    ...(options.manualModel ?? {}),
    parameters: [...(options.manualModel?.parameters ?? []), ...input.parameters],
  };
  let model = manualModel;
  let modelSource: DesignResult["modelSource"] = "manual";
  if (manualModel.parameters.length === 0 && input.qaInstructions === undefined && input.documents.length === 0) {
    diagnostics.push("no parameter model and no documents: only bugs/flows can generate cases");
  }

  if (options.ai !== undefined) {
    const extracted = await extractDesignModel(input, options.ai);
    if (extracted === null) {
      modelSource = "degraded";
      diagnostics.push("AI model extraction unavailable/invalid — continuing with the manual model");
    } else {
      model = mergeModels(manualModel, extracted);
      modelSource = "ai";
    }
  }

  // 2. Apply techniques (deterministic) → seeds.
  const enabled = new Set<TestingTechnique>(options.techniques ?? [
    "equivalence_partitioning",
    "boundary_value_analysis",
    "decision_table",
    "state_transition",
    "pairwise",
    "model_based",
    "negative_testing",
  ]);
  const seeds: CaseSeed[] = [];
  if (enabled.has("equivalence_partitioning")) seeds.push(...equivalencePartitioning(model.parameters));
  if (enabled.has("boundary_value_analysis")) seeds.push(...boundaryValueAnalysis(model.parameters));
  if (enabled.has("decision_table")) seeds.push(...decisionTableTesting(model.decisionTables));
  if (enabled.has("state_transition")) seeds.push(...stateTransitionTesting(model.stateMachines));
  if (enabled.has("pairwise")) seeds.push(...pairwiseCombinations(model.parameters, options.maxPairwiseCases ?? 36));
  // Bug-driven regression cases and discovered-flow scenarios are always
  // generated from the input itself (no technique gate: they are direct
  // traces of historical bugs and discovered behavior).
  seeds.push(...bugRegressionSeeds(input.bugs));
  seeds.push(...discoveredFlowSeeds(input.discoveredFlows));

  if (seeds.length === 0) {
    diagnostics.push("no cases generated: the input produced no applicable technique material");
  }

  // 3. Risk-based prioritization policy, then stable ids in final order.
  const prioritized = applyRiskBasedPrioritization(seeds);
  const start = options.startCaseNumber ?? 1;
  const cases: TestCase[] = prioritized.map((seed, index) => ({
    id: caseId(start + index),
    title: seed.title,
    description: seed.description,
    objective: seed.objective,
    priority: PRIORITY_BY_RISK[seed.risk],
    risk: seed.risk,
    testType: seed.testType,
    technique: seed.technique,
    requirementIds: seed.requirementIds,
    preconditions: seed.preconditions,
    testData: seed.testData,
    steps: seed.steps,
    expectedResults: seed.expectedResults,
    evidence: [],
    confidence: seed.confidence,
    dependencies: [],
    // Human approval is explicit: designed cases always start pending (§9).
    approvalStatus: "pending",
    oracleMode: seed.oracleMode,
  }));

  // Schema-validate everything before returning (fail fast on generator bugs).
  for (const testCase of cases) {
    // Throws on invalid structure — a generator bug must never slip through.
    testCaseSchema.parse(testCase);
  }

  // 4. Redundancy + coverage analysis.
  const analysis = analyzeDesign(cases, input.requirements);

  return { cases, analysis, model, modelSource, diagnostics };
}
