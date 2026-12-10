import type {
  BusinessRule,
  DecisionTable,
  DiscoveredFlow,
  ExpectedResult,
  HistoricalBug,
  Parameter,
  RiskLevel,
  StateMachine,
  TestCaseStep,
  TestCaseType,
  TestingTechnique,
} from "./contracts.js";

/**
 * Deterministic formal testing techniques (instructions §8). Every function
 * is pure: it turns model data into case SEEDS; generate.ts assembles the
 * final TestCases (ids, confidence, approval status). No AI here — the
 * algorithms must be reproducible in CI without any provider.
 */

/** A generated-case skeleton before id/confidence assembly. */
export interface CaseSeed {
  title: string;
  description: string;
  objective: string;
  testType: TestCaseType;
  technique: TestingTechnique;
  requirementIds: string[];
  preconditions: string[];
  testData: Array<Record<string, unknown>>;
  steps: TestCaseStep[];
  expectedResults: ExpectedResult[];
  risk: RiskLevel;
  /** Base confidence 0..1 before assembly adjustments. */
  confidence: number;
  oracleMode: "requirement" | "characterization" | "exploratory" | "invariant";
}

const RISK_ORDER: Record<RiskLevel, number> = { low: 0, medium: 1, high: 2, critical: 3 };

function maxRisk(...risks: RiskLevel[]): RiskLevel {
  return risks.reduce((acc, risk) => (RISK_ORDER[risk] > RISK_ORDER[acc] ? risk : acc), "low" as RiskLevel);
}

// ---------------------------------------------------------------------------
// Equivalence Partitioning
// ---------------------------------------------------------------------------

/**
 * One case per equivalence partition of every parameter: valid partitions
 * must be accepted, invalid ones rejected. Invalid partitions are negative
 * cases (negative testing emerges from the technique, not from the AI).
 */
export function equivalencePartitioning(parameters: readonly Parameter[]): CaseSeed[] {
  const seeds: CaseSeed[] = [];
  for (const parameter of parameters) {
    for (const partition of parameter.partitions) {
      const value = partition.exampleValues[0]!;
      const requirementIds = parameter.requirementIds;
      seeds.push({
        title: `${parameter.name}: ${partition.label}`,
        description:
          `Verify the "${parameter.name}" field with a value from the "${partition.label}" partition ` +
          `(example: ${value}).${partition.description !== undefined ? ` ${partition.description}` : ""}`,
        objective: partition.valid
          ? `Values in the "${partition.label}" partition are accepted.`
          : `Values in the "${partition.label}" partition are rejected.`,
        testType: partition.valid ? "functional" : "negative",
        technique: "equivalence_partitioning",
        requirementIds,
        preconditions: [],
        testData: [{ [parameter.id]: value }],
        steps: [
          {
            order: 1,
            action: `Enter ${value} in "${parameter.name}" and submit the form.`,
            data: { [parameter.id]: value },
          },
        ],
        expectedResults: [
          {
            description: partition.valid
              ? `The value "${value}" (${partition.label}) is accepted and the submission succeeds.`
              : `The value "${value}" (${partition.label}) is rejected with a validation error.`,
            provenance: {
              source: "documented",
              ...(requirementIds.length > 0 ? { ref: requirementIds[0] } : {}),
              note: `Equivalence partition "${partition.id}"`,
            },
          },
        ],
        risk: parameter.risk,
        confidence: 0.8,
        oracleMode: "requirement",
      });
    }
  }
  return seeds;
}

// ---------------------------------------------------------------------------
// Boundary Value Analysis
// ---------------------------------------------------------------------------

/**
 * For every numeric parameter with a range: the classic boundary cases
 * (min-1, min, max, max+1) plus the interior. Out-of-range values are
 * negative cases.
 */
export function boundaryValueAnalysis(parameters: readonly Parameter[]): CaseSeed[] {
  const seeds: CaseSeed[] = [];
  for (const parameter of parameters) {
    const range = parameter.numericRange;
    if (range === undefined) continue;
    const { min, max } = range;
    if (max < min) continue; // degenerate range: skip
    const unit = range.unit !== undefined ? ` ${range.unit}` : "";
    const boundaries: Array<{ value: number; valid: boolean; label: string }> = [
      { value: min, valid: true, label: "minimum (accepted)" },
      { value: min - 1, valid: false, label: "below minimum (rejected)" },
      { value: max, valid: true, label: "maximum (accepted)" },
      { value: max + 1, valid: false, label: "above maximum (rejected)" },
    ];
    // Interior value only when the range actually has one.
    if (max - min >= 2) {
      boundaries.splice(1, 0, { value: Math.floor((min + max) / 2), valid: true, label: "interior value (accepted)" });
    }
    for (const boundary of boundaries) {
      const requirementIds = parameter.requirementIds;
      seeds.push({
        title: `${parameter.name}: boundary ${boundary.label}`,
        description: `Verify "${parameter.name}" at the boundary ${boundary.value}${unit} (${boundary.label}).`,
        objective: boundary.valid
          ? `The value ${boundary.value} is within the accepted range [${min}, ${max}].`
          : `The value ${boundary.value} is outside the accepted range [${min}, ${max}].`,
        testType: boundary.valid ? "functional" : "negative",
        technique: "boundary_value_analysis",
        requirementIds,
        preconditions: [],
        testData: [{ [parameter.id]: boundary.value }],
        steps: [
          {
            order: 1,
            action: `Enter ${boundary.value} in "${parameter.name}" and submit the form.`,
            data: { [parameter.id]: boundary.value },
          },
        ],
        expectedResults: [
          {
            description: boundary.valid
              ? `The value ${boundary.value} is accepted (range [${min}, ${max}]).`
              : `The value ${boundary.value} is rejected (range [${min}, ${max}]).`,
            provenance: {
              source: "documented",
              ...(requirementIds.length > 0 ? { ref: requirementIds[0] } : {}),
              note: `Boundary ${boundary.value} of range [${min}, ${max}]`,
            },
          },
        ],
        risk: maxRisk(parameter.risk, boundary.valid ? "low" : "medium"),
        confidence: 0.8,
        oracleMode: "requirement",
      });
    }
  }
  return seeds;
}

// ---------------------------------------------------------------------------
// Decision Table Testing
// ---------------------------------------------------------------------------

/** One case per rule row: conditions in, outcome out. */
export function decisionTableTesting(tables: readonly DecisionTable[]): CaseSeed[] {
  const seeds: CaseSeed[] = [];
  for (const table of tables) {
    table.rules.forEach((rule, ruleIndex) => {
      const data: Record<string, unknown> = {};
      const conditionTexts: string[] = [];
      table.conditions.forEach((condition, conditionIndex) => {
        const value = rule.values[conditionIndex] ?? "";
        data[condition] = value;
        conditionTexts.push(`${condition} = ${value}`);
      });
      seeds.push({
        title: `${table.name}: rule ${ruleIndex + 1} (${rule.outcome})`,
        description: `Verify the decision table "${table.name}" for the combination: ${conditionTexts.join("; ")}.`,
        objective: `The outcome for this combination is: ${rule.outcome}.`,
        testType: "functional",
        technique: "decision_table",
        requirementIds: table.requirementIds,
        preconditions: [],
        testData: [data],
        steps: [
          {
            order: 1,
            action: `Set up the conditions (${conditionTexts.join("; ")}) and evaluate the outcome.`,
            data,
          },
        ],
        expectedResults: [
          {
            description: `The outcome is: ${rule.outcome}.`,
            provenance: {
              source: "documented",
              ...(table.requirementIds.length > 0 ? { ref: table.requirementIds[0] } : {}),
              note: `Decision table "${table.id}", rule ${ruleIndex + 1}`,
            },
          },
        ],
        risk: "medium",
        confidence: 0.8,
        oracleMode: "requirement",
      });
    });
  }
  return seeds;
}

// ---------------------------------------------------------------------------
// State Transition Testing
// ---------------------------------------------------------------------------

/** One case per transition (trigger fires, target state reached) + one invalid-transition case per machine. */
export function stateTransitionTesting(machines: readonly StateMachine[]): CaseSeed[] {
  const seeds: CaseSeed[] = [];
  for (const machine of machines) {
    for (const transition of machine.transitions) {
      seeds.push({
        title: `${machine.name}: ${transition.from} --${transition.trigger}--> ${transition.to}`,
        description: `From state "${transition.from}", the trigger "${transition.trigger}" must move the system to "${transition.to}".`,
        objective: `The transition ${transition.from} → ${transition.to} on "${transition.trigger}" works as specified.`,
        testType: "functional",
        technique: "state_transition",
        requirementIds: machine.requirementIds,
        preconditions: [`System is in state "${transition.from}".`],
        testData: [{ from: transition.from, trigger: transition.trigger, to: transition.to }],
        steps: [
          { order: 1, action: `Reach the initial state "${transition.from}".` },
          { order: 2, action: `Fire the trigger "${transition.trigger}".`, data: { trigger: transition.trigger } },
        ],
        expectedResults: [
          {
            description: `The system reaches state "${transition.to}".`,
            provenance: {
              source: "documented",
              ...(machine.requirementIds.length > 0 ? { ref: machine.requirementIds[0] } : {}),
              note: `Transition ${transition.from} → ${transition.to}`,
            },
          },
        ],
        risk: "medium",
        confidence: 0.75,
        oracleMode: "requirement",
      });
    }
    // Invalid transition: a trigger not defined from a non-initial state must
    // be rejected (state machines reject unspecified behavior).
    const definedTriggers = new Set(machine.transitions.filter((t) => t.from === machine.initial).map((t) => t.trigger));
    const allTriggers = [...new Set(machine.transitions.map((t) => t.trigger))];
    const undefinedTrigger = allTriggers.find((trigger) => !definedTriggers.has(trigger));
    if (undefinedTrigger !== undefined) {
      seeds.push({
        title: `${machine.name}: invalid trigger from "${machine.initial}"`,
        description: `The trigger "${undefinedTrigger}" is not valid from the initial state "${machine.initial}" and must be rejected.`,
        objective: "Unspecified transitions do not change the state.",
        testType: "negative",
        technique: "state_transition",
        requirementIds: machine.requirementIds,
        preconditions: [`System is in state "${machine.initial}".`],
        testData: [{ from: machine.initial, trigger: undefinedTrigger }],
        steps: [
          { order: 1, action: `Reach the initial state "${machine.initial}".` },
          { order: 2, action: `Fire the undefined trigger "${undefinedTrigger}".`, data: { trigger: undefinedTrigger } },
        ],
        expectedResults: [
          {
            description: `The state remains "${machine.initial}" (the trigger is not allowed).`,
            provenance: {
              source: "inferred",
              note: "State machines reject unspecified transitions; validate with the QA.",
            },
          },
        ],
        risk: "medium",
        confidence: 0.5,
        oracleMode: "requirement",
      });
    }
  }
  return seeds;
}

// ---------------------------------------------------------------------------
// Pairwise (combinatorial) testing
// ---------------------------------------------------------------------------

/**
 * Greedy pairwise covering array over the given parameters' discrete value
 * sets. Every value pair of every two parameters appears in at least one
 * case (the definition of pairwise coverage); the case count is bounded by
 * `maxCases`. For small inputs this degenerates to the full cross product.
 *
 * Algorithm: while uncovered pair-combinations remain, force one uncovered
 * combination into an assignment and fill the remaining parameters greedily
 * (each value chosen to newly cover the most remaining combinations). The
 * forced combination guarantees progress.
 */
export function pairwiseCombinations(parameters: readonly Parameter[], maxCases = 36): CaseSeed[] {
  // Only parameters with a small, discrete value set participate.
  const valueSets = parameters
    .map((parameter) => {
      const values =
        parameter.enumValues.length > 0
          ? parameter.enumValues
          : [...new Set(parameter.partitions.flatMap((partition) => partition.exampleValues))];
      return { parameter, values: values.length > 0 ? values : null };
    })
    .filter((entry): entry is { parameter: Parameter; values: string[] } => entry.values !== null);

  if (valueSets.length < 2) return [];

  // Every value-pair combination that must be covered at least once. Keys
  // are index-based (value strings may contain arbitrary characters).
  const pairKeys = new Map<string, { i: number; j: number; vi: string; vj: string }>();
  for (let i = 0; i < valueSets.length; i++) {
    for (let j = i + 1; j < valueSets.length; j++) {
      valueSets[i]!.values.forEach((vi, viIndex) => {
        valueSets[j]!.values.forEach((vj, vjIndex) => {
          pairKeys.set(`${i}|${viIndex}|${j}|${vjIndex}`, { i, j, vi, vj });
        });
      });
    }
  }
  const remaining = new Set(pairKeys.keys());

  const coverageOf = (assignment: Array<string | undefined>): Set<string> => {
    const keys = new Set<string>();
    for (let i = 0; i < valueSets.length; i++) {
      for (let j = i + 1; j < valueSets.length; j++) {
        const vi = assignment[i];
        const vj = assignment[j];
        if (vi === undefined || vj === undefined) continue;
        const viIndex = valueSets[i]!.values.indexOf(vi);
        const vjIndex = valueSets[j]!.values.indexOf(vj);
        if (viIndex >= 0 && vjIndex >= 0) keys.add(`${i}|${viIndex}|${j}|${vjIndex}`);
      }
    }
    return keys;
  };

  const assignments: string[][] = [];
  while (remaining.size > 0 && assignments.length < maxCases) {
    // Force one uncovered combination into the assignment (guaranteed progress).
    const forced = pairKeys.get([...remaining][0]!)!;
    const assignment: Array<string | undefined> = new Array(valueSets.length).fill(undefined);
    assignment[forced.i] = forced.vi;
    assignment[forced.j] = forced.vj;
    // Fill the remaining parameters greedily: most newly covered pairs first.
    for (let k = 0; k < valueSets.length; k++) {
      if (assignment[k] !== undefined) continue;
      let bestValue = valueSets[k]!.values[0]!;
      let bestGain = -1;
      for (const value of valueSets[k]!.values) {
        const candidate = assignment.slice();
        candidate[k] = value;
        let gain = 0;
        for (const key of coverageOf(candidate)) {
          if (remaining.has(key)) gain += 1;
        }
        if (gain > bestGain) {
          bestGain = gain;
          bestValue = value;
        }
      }
      assignment[k] = bestValue;
    }
    for (const key of coverageOf(assignment)) remaining.delete(key);
    assignments.push(assignment as string[]);
  }

  const requirementIds = [...new Set(valueSets.flatMap((entry) => entry.parameter.requirementIds))];
  return assignments.map((assignment, caseIndex) => {
    const data: Record<string, unknown> = {};
    const texts: string[] = [];
    assignment.forEach((value, paramIndex) => {
      const parameter = valueSets[paramIndex]!.parameter;
      data[parameter.id] = value;
      texts.push(`${parameter.name} = ${value}`);
    });
    return {
      title: `Combination ${caseIndex + 1}: ${texts.join(", ")}`,
      description: `Pairwise combination ${caseIndex + 1} of ${valueSets.length} parameters: ${texts.join("; ")}.`,
      objective: "The combination behaves as specified (no pairwise interaction defects).",
      testType: "functional",
      technique: "pairwise",
      requirementIds,
      preconditions: [],
      testData: [data],
      steps: [
        {
          order: 1,
          action: `Configure the form with (${texts.join("; ")}) and submit.`,
          data,
        },
      ],
      expectedResults: [
        {
          description: "The combination is processed according to the business rules (no interaction defects).",
          provenance: {
            source: "inferred",
            ...(requirementIds.length > 0 ? { ref: requirementIds[0] } : {}),
            note: `Pairwise covering array, case ${caseIndex + 1}`,
          },
        },
      ],
      risk: maxRisk(...valueSets.map((entry) => entry.parameter.risk)),
      confidence: 0.6,
      oracleMode: "requirement",
    };
  });
}

// ---------------------------------------------------------------------------
// Bug-driven regression + discovered-flow scenarios
// ---------------------------------------------------------------------------

/** Each historical bug suggests a regression case reproducing its failure. */
export function bugRegressionSeeds(bugs: readonly HistoricalBug[]): CaseSeed[] {
  return bugs.map((bug) => ({
    title: `Regression: ${bug.title}`,
    description: `Reproduce the historical bug ${bug.id} and verify it stays fixed. ${bug.description}`,
    objective: `Bug ${bug.id} does not regress.`,
    testType: "regression",
    technique: "negative_testing",
    requirementIds: [bug.id],
    preconditions: [],
    testData: [],
    steps: [
      {
        order: 1,
        action: `Reproduce the scenario of bug ${bug.id}: ${bug.description}`,
      },
    ],
    expectedResults: [
      {
        description: `The bug ${bug.id} does not occur (regression guard).`,
        provenance: { source: "documented", ref: bug.id, note: "Historical bug reproduction" },
      },
    ],
    risk: "high",
    confidence: 0.7,
    oracleMode: "requirement",
  }));
}

/** Each discovered flow becomes an end-to-end scenario case (model-based). */
export function discoveredFlowSeeds(flows: readonly DiscoveredFlow[]): CaseSeed[] {
  return flows.map((flow) => ({
    title: `Flow: ${flow.name}`,
    description: `End-to-end scenario through the discovered flow "${flow.name}": ${flow.steps.join(" → ")}.`,
    objective: `The flow "${flow.name}" completes successfully end to end.`,
    testType: "integration",
    technique: "model_based",
    requirementIds: [],
    preconditions: [],
    testData: [],
    steps: flow.steps.map((step, index) => ({ order: index + 1, action: step })),
    expectedResults: [
      {
        description: `The flow "${flow.name}" completes without errors.`,
        provenance: {
          source: "observed",
          note: "Flow discovered during exploration; the expected result must be validated by a QA.",
        },
      },
    ],
    risk: "medium",
    confidence: 0.5,
    oracleMode: "characterization",
  }));
}

// ---------------------------------------------------------------------------
// Risk-based prioritization (policy, not generation)
// ---------------------------------------------------------------------------

/**
 * Risk-based testing as a prioritization policy (§8): priority follows risk,
 * and the case list is sorted so the riskiest cases come first.
 */
export function applyRiskBasedPrioritization<T extends { risk: RiskLevel; title: string }>(cases: T[]): T[] {
  return [...cases].sort((a, b) => RISK_ORDER[b.risk] - RISK_ORDER[a.risk] || a.title.localeCompare(b.title));
}

export { maxRisk };
export type { BusinessRule };
