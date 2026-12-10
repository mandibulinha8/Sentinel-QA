import { z } from "zod";

/**
 * AI Test Designer contracts (instructions §8, §9).
 *
 * The designer generates STRUCTURED TEST CASES (never code). Every case
 * carries its objective, technique, traceability to requirements, expected
 * results with provenance (§9: observed ≠ approved) and an approval status.
 */

// ---------------------------------------------------------------------------
// Inputs (ingestion)
// ---------------------------------------------------------------------------

export const requirementSourceSchema = z.enum([
  "story",
  "acceptance_criteria",
  "functional",
  "documentation",
  "api_spec",
  "qa_instruction",
  "bug",
]);
export type RequirementSource = z.infer<typeof requirementSourceSchema>;

export const requirementSchema = z.object({
  /** Stable requirement id (e.g. "AUTH-REQ-001"); cases trace to it. */
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  source: requirementSourceSchema,
});
export type Requirement = z.infer<typeof requirementSchema>;

export const designDocumentSchema = z.object({
  title: z.string().min(1),
  content: z.string().min(1),
});
export type DesignDocument = z.infer<typeof designDocumentSchema>;

export const historicalBugSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
});
export type HistoricalBug = z.infer<typeof historicalBugSchema>;

export const existingTestSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  requirementIds: z.array(z.string().min(1)).default([]),
});
export type ExistingTest = z.infer<typeof existingTestSchema>;

export const discoveredFlowSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Human-readable step descriptions of the discovered flow. */
  steps: z.array(z.string().min(1)).min(1),
});
export type DiscoveredFlow = z.infer<typeof discoveredFlowSchema>;

/** Full designer input: everything the QA feeds the design job (§8 inputs). */
export const designInputSchema = z.object({
  requirements: z.array(requirementSchema).default([]),
  documents: z.array(designDocumentSchema).default([]),
  bugs: z.array(historicalBugSchema).default([]),
  existingTests: z.array(existingTestSchema).default([]),
  discoveredFlows: z.array(discoveredFlowSchema).default([]),
  /** Free-form QA instructions steering the design. */
  qaInstructions: z.string().optional(),
  /** Pre-extracted parameter model (skips AI extraction for those params). */
  parameters: z.array(z.lazy(() => parameterSchema)).default([]),
});
export type DesignInput = z.infer<typeof designInputSchema>;

// ---------------------------------------------------------------------------
// Parameter model (AI extraction target / manual input)
// ---------------------------------------------------------------------------

export const parameterKindSchema = z.enum(["text", "email", "number", "boolean", "enum", "date"]);
export type ParameterKind = z.infer<typeof parameterKindSchema>;

export const riskLevelSchema = z.enum(["low", "medium", "high", "critical"]);
export type RiskLevel = z.infer<typeof riskLevelSchema>;

export const partitionSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  /** Representative values for this partition. */
  exampleValues: z.array(z.string().min(1)).min(1),
  /** Valid partitions accept; invalid partitions must be rejected. */
  valid: z.boolean().default(true),
});
export type Partition = z.infer<typeof partitionSchema>;

export const parameterSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: parameterKindSchema,
  /** Requirements this parameter belongs to. */
  requirementIds: z.array(z.string().min(1)).default([]),
  /** Equivalence partitions (EP input). */
  partitions: z.array(partitionSchema).default([]),
  /** Numeric range (BVA input). */
  numericRange: z
    .object({
      min: z.number(),
      max: z.number(),
      unit: z.string().optional(),
    })
    .optional(),
  /** Allowed values for enum parameters (pairwise input). */
  enumValues: z.array(z.string().min(1)).default([]),
  rules: z.array(z.string().min(1)).default([]),
  risk: riskLevelSchema.default("medium"),
});
export type Parameter = z.infer<typeof parameterSchema>;

export const businessRuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  requirementIds: z.array(z.string().min(1)).default([]),
  parameterIds: z.array(z.string().min(1)).default([]),
});
export type BusinessRule = z.infer<typeof businessRuleSchema>;

export const riskSchema = z.object({
  description: z.string().min(1),
  requirementIds: z.array(z.string().min(1)).default([]),
  severity: riskLevelSchema,
});
export type DesignRisk = z.infer<typeof riskSchema>;

export const decisionTableSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Condition names (columns); each rule row states the condition values. */
  conditions: z.array(z.string().min(1)).min(1),
  rules: z
    .array(
      z.object({
        /** One value per condition. */
        values: z.array(z.string().min(1)),
        outcome: z.string().min(1),
      }),
    )
    .min(1),
  requirementIds: z.array(z.string().min(1)).default([]),
});
export type DecisionTable = z.infer<typeof decisionTableSchema>;

export const stateMachineSchema = z.object({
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
});
export type StateMachine = z.infer<typeof stateMachineSchema>;

/** The complete design model (AI-extracted or provided). */
export const designModelSchema = z.object({
  parameters: z.array(parameterSchema).default([]),
  rules: z.array(businessRuleSchema).default([]),
  risks: z.array(riskSchema).default([]),
  decisionTables: z.array(decisionTableSchema).default([]),
  stateMachines: z.array(stateMachineSchema).default([]),
});
export type DesignModel = z.infer<typeof designModelSchema>;

// ---------------------------------------------------------------------------
// Test cases (§8: every case carries all of these fields)
// ---------------------------------------------------------------------------

export const testCasePrioritySchema = z.enum(["low", "medium", "high", "critical"]);

export const testCaseTypeSchema = z.enum([
  "functional",
  "negative",
  "security",
  "regression",
  "integration",
  "smoke",
]);
export type TestCaseType = z.infer<typeof testCaseTypeSchema>;

export const testingTechniqueSchema = z.enum([
  "equivalence_partitioning",
  "boundary_value_analysis",
  "decision_table",
  "state_transition",
  "pairwise",
  "model_based",
  "negative_testing",
  "risk_based",
  "scenario",
]);
export type TestingTechnique = z.infer<typeof testingTechniqueSchema>;

export const approvalStatusSchema = z.enum(["pending", "approved", "rejected"]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export const oracleModeSchema = z.enum(["requirement", "characterization", "exploratory", "invariant"]);
export type OracleMode = z.infer<typeof oracleModeSchema>;

/** Expected result with its provenance (§9): never silently "correct". */
export const expectedResultSchema = z.object({
  description: z.string().min(1),
  provenance: z.object({
    source: z.enum(["observed", "inferred", "documented", "approved"]),
    /** Reference to the justifying artifact (requirement id, rule, bug…). */
    ref: z.string().min(1).optional(),
    note: z.string().min(1).optional(),
  }),
});
export type ExpectedResult = z.infer<typeof expectedResultSchema>;

export const testCaseStepSchema = z.object({
  order: z.number().int().positive(),
  action: z.string().min(1),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type TestCaseStep = z.infer<typeof testCaseStepSchema>;

export const testCaseSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  objective: z.string().min(1),
  priority: testCasePrioritySchema,
  risk: riskLevelSchema,
  testType: testCaseTypeSchema,
  technique: testingTechniqueSchema,
  /** Requirement ids this case covers (traceability). */
  requirementIds: z.array(z.string().min(1)),
  preconditions: z.array(z.string().min(1)).default([]),
  /** Data rows (one row = one variation). */
  testData: z.array(z.record(z.string(), z.unknown())).default([]),
  steps: z.array(testCaseStepSchema).min(1),
  expectedResults: z.array(expectedResultSchema).min(1),
  evidence: z.array(z.string().min(1)).default([]),
  /** 0..1 — how trustworthy the design is (provenance + technique strength). */
  confidence: z.number().min(0).max(1),
  dependencies: z.array(z.string().min(1)).default([]),
  approvalStatus: approvalStatusSchema.default("pending"),
  oracleMode: oracleModeSchema.default("requirement"),
});
export type TestCase = z.infer<typeof testCaseSchema>;

// ---------------------------------------------------------------------------
// Design results (generation + analysis output)
// ---------------------------------------------------------------------------

export const designAnalysisSchema = z.object({
  /** Groups of duplicate/overlapping case ids. */
  duplicates: z.array(z.array(z.string().min(1))),
  /** Requirements with no covering case. */
  uncoveredRequirements: z.array(z.string().min(1)),
  /** Requirements covered by exactly one case (fragile coverage). */
  singleCoverage: z.array(z.string().min(1)),
});
export type DesignAnalysis = z.infer<typeof designAnalysisSchema>;

export const designResultSchema = z.object({
  cases: z.array(testCaseSchema),
  analysis: designAnalysisSchema,
  model: designModelSchema,
  /** How the model was produced: AI extraction, manual input, or degraded. */
  modelSource: z.enum(["ai", "manual", "degraded"]),
  diagnostics: z.array(z.string().min(1)).default([]),
});
export type DesignResult = z.infer<typeof designResultSchema>;
