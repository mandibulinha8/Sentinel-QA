import { describe, expect, it } from "vitest";
import { parseTestIr, type Step, type TestIr } from "@sentinelqa/ir";
import type { LocatedCandidate, LocatorPolicy } from "@sentinelqa/elements";
import {
  analyzeAssertions,
  analyzeDuplicates,
  analyzeLocators,
  analyzeSchema,
  analyzeSleeps,
  analyzeUnnecessarySteps,
} from "./static.js";
import { computeCoverage, computeEstimatedCoverage, computeObservedCoverage } from "./coverage.js";
import { analyzeFlakiness, analyzeIsolation, collectRepeatedRuns, computeFlakiness } from "./flakiness.js";
import { analyzeMutations, applyMutation, runMutationTests, validateMutation } from "./mutation.js";
import { buildSuiteQualityReport, summarize } from "./report.js";
import type { MutationOutcome, QualityCheck, SourceMutation } from "./contracts.js";

/**
 * Test Quality Engine unit tests (instructions §14): every analysis is pure
 * and its verdicts carry real evidence — nothing invented.
 */

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function ir(overrides: Partial<TestIr> & { id: string; steps: Step[] }): TestIr {
  return parseTestIr({
    schemaVersion: "1",
    name: `Test ${overrides.id}`,
    suite: "quality",
    requirements: [],
    priority: "medium",
    tags: [],
    oracleMode: "requirement",
    variables: {},
    data: {},
    setup: [],
    teardown: [],
    metadata: { generatedBy: "manual" },
    ...overrides,
  });
}

const NAVIGATE: Step = { kind: "navigate", target: "/#/login" };
const CLICK_SUBMIT: Step = { kind: "click", element: "login.submit" };
const ASSERT_URL: Step = {
  kind: "assert",
  target: { url: true },
  check: "contains",
  expected: "/dashboard",
  provenance: { source: "documented" },
};
const VISIBLE_ASSERT: Step = {
  kind: "assert",
  target: { element: "dashboard.welcome" },
  check: "visible",
  provenance: { source: "observed" },
};

const POLICY: LocatorPolicy = {
  enabledStrategies: ["testid", "role", "label", "id", "attribute", "css"],
  ambiguityPolicy: "flag",
  forbidFragile: true,
};

function located(candidate: LocatedCandidate["candidate"] & { strategy: string }, rank = 0): LocatedCandidate {
  return { candidate: candidate as LocatedCandidate["candidate"], meta: { rank, source: "discovery" } };
}

// ---------------------------------------------------------------------------
// Static analysis
// ---------------------------------------------------------------------------

describe("analyzeSchema", () => {
  it("passes valid tests", () => {
    const checks = analyzeSchema([ir({ id: "Q-1", steps: [NAVIGATE] })]);
    expect(checks[0]!.status).toBe("pass");
  });

  it("flags invalid IR with the offending test ids", () => {
    const broken = { ...ir({ id: "Q-2", steps: [NAVIGATE] }), name: "" } as unknown as TestIr;
    const checks = analyzeSchema([ir({ id: "Q-1", steps: [NAVIGATE] }), broken]);
    expect(checks[0]!.status).toBe("fail");
    expect(checks[0]!.testIds).toEqual(["Q-2"]);
  });
});

describe("analyzeAssertions", () => {
  it("fails tests without assertions", () => {
    const checks = analyzeAssertions([ir({ id: "Q-3", steps: [NAVIGATE, CLICK_SUBMIT] })]);
    const none = checks.find((check) => check.id === "assertions-none");
    expect(none!.status).toBe("fail");
    expect(none!.testIds).toEqual(["Q-3"]);
  });

  it("warns on weak (stateless-only) assertions", () => {
    const checks = analyzeAssertions([ir({ id: "Q-4", steps: [NAVIGATE, VISIBLE_ASSERT] })]);
    const weak = checks.find((check) => check.id === "assertions-weak");
    expect(weak!.status).toBe("warn");
    expect(weak!.testIds).toEqual(["Q-4"]);
  });

  it("passes content assertions (the deliberately weakened test is marked)", () => {
    // A test weakened to only `visible` checks IS flagged — acceptance criterion.
    const weakened = analyzeAssertions([ir({ id: "Q-4", steps: [NAVIGATE, VISIBLE_ASSERT] })]);
    expect(weakened.find((check) => check.id === "assertions-weak")!.status).toBe("warn");
    // The same test with a content assertion passes.
    const strong = analyzeAssertions([ir({ id: "Q-5", steps: [NAVIGATE, ASSERT_URL] })]);
    expect(strong.find((check) => check.id === "assertions-weak")!.status).toBe("pass");
    expect(strong.find((check) => check.id === "assertions-none")!.status).toBe("pass");
  });
});

describe("analyzeSleeps", () => {
  it("detects hardcoded waits in generated source", () => {
    const checks = analyzeSleeps([], { "Q-6": "await page.waitForTimeout(2000);" });
    expect(checks[0]!.status).toBe("warn");
    expect(checks[0]!.testIds).toEqual(["Q-6"]);
  });

  it("detects setTimeout/sleep patterns", () => {
    const checks = analyzeSleeps([], { "Q-7": "setTimeout(() => {}, 100);" });
    expect(checks[0]!.status).toBe("warn");
  });

  it("detects oversized IR timeouts (inside if branches too)", () => {
    const oversized: Step = {
      kind: "if",
      when: "{{flag}}",
      then: [{ kind: "waitFor", url: "/x", timeoutMs: 30_000 }],
    };
    const checks = analyzeSleeps([ir({ id: "Q-8", steps: [oversized] })]);
    expect(checks[0]!.status).toBe("warn");
    expect(checks[0]!.testIds).toEqual(["Q-8"]);
  });

  it("passes clean tests", () => {
    const checks = analyzeSleeps([ir({ id: "Q-9", steps: [NAVIGATE] })], { "Q-9": "await page.getByTestId('x').click();" });
    expect(checks[0]!.status).toBe("pass");
  });
});

describe("analyzeDuplicates", () => {
  it("flags identical step sequences", () => {
    const steps = [NAVIGATE, CLICK_SUBMIT, ASSERT_URL];
    const checks = analyzeDuplicates([
      ir({ id: "Q-10", steps }),
      ir({ id: "Q-11", steps }),
    ]);
    expect(checks[0]!.status).toBe("warn");
    expect(checks[0]!.testIds).toEqual(["Q-10", "Q-11"]);
  });

  it("passes distinct sequences", () => {
    const checks = analyzeDuplicates([
      ir({ id: "Q-12", steps: [NAVIGATE, ASSERT_URL] }),
      ir({ id: "Q-13", steps: [NAVIGATE, CLICK_SUBMIT] }),
    ]);
    expect(checks[0]!.status).toBe("pass");
  });
});

describe("analyzeUnnecessarySteps", () => {
  it("flags consecutive duplicate steps", () => {
    const checks = analyzeUnnecessarySteps([ir({ id: "Q-14", steps: [NAVIGATE, CLICK_SUBMIT, CLICK_SUBMIT] })]);
    expect(checks[0]!.status).toBe("warn");
    expect(checks[0]!.testIds).toEqual(["Q-14"]);
  });

  it("passes distinct consecutive steps", () => {
    const checks = analyzeUnnecessarySteps([ir({ id: "Q-15", steps: [NAVIGATE, CLICK_SUBMIT] })]);
    expect(checks[0]!.status).toBe("pass");
  });
});

describe("analyzeLocators", () => {
  const test = ir({ id: "Q-16", steps: [NAVIGATE, CLICK_SUBMIT] });

  it("fails when the referenced element is unknown", () => {
    const checks = analyzeLocators({ tests: [test], elements: new Map(), policy: POLICY });
    const known = checks.find((check) => check.id === "locator-known");
    expect(known!.status).toBe("fail");
    expect(known!.testIds).toEqual(["Q-16"]);
  });

  it("fails when candidates cannot resolve under policy", () => {
    const elements = new Map([
      ["login.submit", [located({ strategy: "ai", value: { description: "x", grounding: "visual" } })]],
    ]);
    const checks = analyzeLocators({ tests: [test], elements, policy: POLICY });
    expect(checks.find((check) => check.id === "locator-resolvable")!.status).toBe("fail");
  });

  it("warns on ambiguous resolutions (tie at top priority)", () => {
    const elements = new Map([
      [
        "login.submit",
        [
          located({ strategy: "testid", value: "login.submit" }, 0),
          located({ strategy: "testid", value: "submit.button" }, 0),
        ],
      ],
    ]);
    const checks = analyzeLocators({ tests: [test], elements, policy: POLICY });
    expect(checks.find((check) => check.id === "locator-unambiguous")!.status).toBe("warn");
  });

  it("passes when candidates resolve deterministically", () => {
    const elements = new Map([["login.submit", [located({ strategy: "testid", value: "login.submit" })]]]);
    const checks = analyzeLocators({ tests: [test], elements, policy: POLICY });
    expect(checks.every((check) => check.status === "pass")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Coverage (observed vs estimated)
// ---------------------------------------------------------------------------

describe("coverage", () => {
  const tests = [
    ir({ id: "C-1", steps: [NAVIGATE], requirements: ["REQ-1", "REQ-2"] }),
    ir({ id: "C-2", steps: [NAVIGATE], requirements: ["REQ-2"] }),
  ];

  it("computes observed coverage from real requirement references", () => {
    const observed = computeObservedCoverage({ tests, knownRequirements: ["REQ-1", "REQ-2", "REQ-3"] });
    expect(observed.requirementsCovered).toEqual(["REQ-1", "REQ-2"]);
    expect(observed.requirementsUncovered).toEqual(["REQ-3"]);
    expect(observed.requirementsTotal).toBe(3);
    // No KB graph provided: counts stay 0, never guessed.
    expect(observed.statesReferenced).toBe(0);
    expect(observed.transitionsReferenced).toBe(0);
  });

  it("keeps estimates separate and labelled", () => {
    const report = computeCoverage({
      tests,
      knownRequirements: ["REQ-1", "REQ-2", "REQ-3"],
      estimate: { requirementsLikelyCovered: ["REQ-3"], confidence: 0.4, reason: "AI heuristic" },
    });
    expect(report.observed.requirementsCovered).toEqual(["REQ-1", "REQ-2"]);
    expect(report.estimated.available).toBe(true);
    expect(report.estimated.estimate?.requirementsLikelyCovered).toEqual(["REQ-3"]);
    // Observed block never contains estimated data.
    expect(report.observed.requirementsUncovered).toEqual(["REQ-3"]);
  });

  it("reports unavailable estimates honestly by default", () => {
    const estimated = computeEstimatedCoverage({ tests, knownRequirements: [] });
    expect(estimated.available).toBe(false);
    expect(estimated.reason).toContain("observed");
  });

  it("counts KB references when provided", () => {
    const observed = computeObservedCoverage({
      tests,
      knownRequirements: [],
      kb: { statesReferencedByTests: ["s1", "s2"], transitionsReferencedByTests: ["t1"] },
    });
    expect(observed.statesReferenced).toBe(2);
    expect(observed.transitionsReferenced).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Repeated runs + flakiness + isolation
// ---------------------------------------------------------------------------

describe("repeated runs / flakiness", () => {
  it("collects per-test outcomes across runs", () => {
    const summary = collectRepeatedRuns([
      { "T-1": "passed", "T-2": "passed" },
      { "T-1": "failed", "T-2": "passed" },
    ]);
    expect(summary.totalRuns).toBe(2);
    expect(summary.runs["T-1"]).toEqual(["passed", "failed"]);
  });

  it("flags a test whose outcome varies as flaky", () => {
    const summary = collectRepeatedRuns([
      { "T-1": "passed", "T-2": "passed" },
      { "T-1": "failed", "T-2": "passed" },
    ]);
    const results = computeFlakiness(summary);
    expect(results.find((r) => r.testId === "T-1")!.flaky).toBe(true);
    expect(results.find((r) => r.testId === "T-2")!.flaky).toBe(false);
  });

  it("ignores skipped runs in the verdict", () => {
    const summary = collectRepeatedRuns([
      { "T-1": "passed" },
      { "T-1": "skipped" },
    ]);
    const results = computeFlakiness(summary);
    expect(results[0]!.runs).toBe(1);
    expect(results[0]!.flaky).toBe(false);
  });

  it("produces a suite check with evidence", () => {
    const summary = collectRepeatedRuns([
      { "T-1": "passed" },
      { "T-1": "failed" },
    ]);
    const checks = analyzeFlakiness(summary);
    expect(checks[0]!.status).toBe("warn");
    expect(checks[0]!.testIds).toEqual(["T-1"]);
    expect(checks[0]!.evidence).toBeDefined();
  });
});

describe("isolation", () => {
  it("flags tests that fail only inside the suite", () => {
    const checks = analyzeIsolation({
      individual: { "T-1": "passed", "T-2": "passed" },
      inSuite: { "T-1": "passed", "T-2": "failed" },
    });
    expect(checks[0]!.status).toBe("fail");
    expect(checks[0]!.testIds).toEqual(["T-2"]);
  });

  it("passes when every test passes in both contexts", () => {
    const checks = analyzeIsolation({
      individual: { "T-1": "passed" },
      inSuite: { "T-1": "passed" },
    });
    expect(checks[0]!.status).toBe("pass");
  });
});

// ---------------------------------------------------------------------------
// Mutation testing
// ---------------------------------------------------------------------------

describe("mutation testing", () => {
  const mutation: SourceMutation = {
    id: "M-1",
    description: "login accepts any password",
    file: "src/auth.ts",
    find: 'if (password !== user.password)',
    replaceWith: "if (false)",
  };

  it("validates unambiguous find strings", () => {
    const content = `export function check(password: string) {\n  ${mutation.find} { return false; }\n}`;
    expect(validateMutation(mutation, content).valid).toBe(true);
  });

  it("rejects missing / repeated find strings", () => {
    expect(validateMutation(mutation, "nothing here").valid).toBe(false);
    const twice = `${mutation.find}\n${mutation.find}`;
    expect(validateMutation(mutation, twice).valid).toBe(false);
  });

  it("applies the mutation purely", () => {
    const content = `a ${mutation.find} b`;
    expect(applyMutation(content, mutation)).toBe("a if (false) b");
  });

  it("detects mutations that break the suite and restores the source", async () => {
    const original = `code with ${mutation.find} inside`;
    const files = new Map<string, string>([[mutation.file, original]]);
    const outcomes = await runMutationTests({
      mutations: [mutation],
      readFile: (path) => files.get(path)!,
      writeFile: (path, content) => files.set(path, content),
      runSuite: async () => ["TC-LOGIN"],
    });
    expect(outcomes[0]!.detected).toBe(true);
    expect(outcomes[0]!.detectedBy).toEqual(["TC-LOGIN"]);
    expect(outcomes[0]!.applicationFailed).toBe(false);
    // Source restored after the run.
    expect(files.get(mutation.file)).toBe(original);
  });

  it("reports undetected mutations (suite stays green)", async () => {
    const outcomes = await runMutationTests({
      mutations: [mutation],
      readFile: () => `code with ${mutation.find} inside`,
      writeFile: () => undefined,
      runSuite: async () => [],
    });
    expect(outcomes[0]!.detected).toBe(false);
    const checks = analyzeMutations(outcomes);
    expect(checks[0]!.status).toBe("fail");
    expect(checks[0]!.detail).toContain("UNDETECTED");
  });

  it("marks unapplied mutations and never leaves the file mutated", async () => {
    const original = "unrelated content";
    const files = new Map<string, string>([[mutation.file, original]]);
    const outcomes = await runMutationTests({
      mutations: [mutation],
      readFile: (path) => files.get(path)!,
      writeFile: (path, content) => files.set(path, content),
      runSuite: async () => [],
    });
    expect(outcomes[0]!.applicationFailed).toBe(true);
    expect(files.get(mutation.file)).toBe(original);
  });

  it("baseline failures do not count as detection", async () => {
    const outcomes = await runMutationTests({
      mutations: [mutation],
      readFile: () => `code with ${mutation.find} inside`,
      writeFile: () => undefined,
      runSuite: async () => ["TC-KNOWN-BROKEN"],
      baselineFailures: ["TC-KNOWN-BROKEN"],
    });
    expect(outcomes[0]!.detected).toBe(false);
    expect(outcomes[0]!.detectedBy).toEqual([]);
  });

  it("aggregate check passes when every mutation is detected", () => {
    const outcome: MutationOutcome = {
      mutation,
      baselinePassed: true,
      detected: true,
      detectedBy: ["TC-1"],
      applicationFailed: false,
    };
    expect(analyzeMutations([outcome])[0]!.status).toBe("pass");
  });
});

// ---------------------------------------------------------------------------
// Report assembly
// ---------------------------------------------------------------------------

describe("report", () => {
  it("scores deterministically from real checks", () => {
    const checks: QualityCheck[] = [
      { id: "a", category: "schema", name: "a", status: "pass", detail: "" },
      { id: "b", category: "static", name: "b", status: "warn", detail: "" },
      { id: "c", category: "locator", name: "c", status: "fail", detail: "" },
    ];
    const summary = summarize(checks);
    expect(summary.totalChecks).toBe(3);
    expect(summary.passed).toBe(1);
    expect(summary.warned).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.score).toBeCloseTo((1 + 0.5) / 3);
  });

  it("builds a full report with coverage and execution checks", () => {
    const tests = [ir({ id: "R-1", steps: [NAVIGATE, ASSERT_URL], requirements: ["REQ-1"] })];
    const report = buildSuiteQualityReport({
      projectId: "p1",
      suite: "quality",
      tests,
      repeatedRuns: collectRepeatedRuns([{ "R-1": "passed" }, { "R-1": "passed" }]),
      mutationOutcomes: [
        {
          mutation: { id: "M-x", description: "d", file: "f", find: "a", replaceWith: "b" },
          baselinePassed: true,
          detected: true,
          detectedBy: ["R-1"],
          applicationFailed: false,
        },
      ],
    });
    expect(report.projectId).toBe("p1");
    expect(report.testCount).toBe(1);
    expect(report.summary.totalChecks).toBeGreaterThan(0);
    // Static + flakiness + mutation checks all present.
    const categories = new Set(report.checks.map((check) => check.category));
    expect(categories.has("schema")).toBe(true);
    expect(categories.has("flakiness")).toBe(true);
    expect(categories.has("mutation")).toBe(true);
    // Coverage derived from the tests themselves when no input given.
    expect(report.coverage.observed.requirementsCovered).toEqual(["REQ-1"]);
    expect(report.summary.score).toBeGreaterThan(0);
  });

  it("report validates against the persisted schema", async () => {
    const { suiteQualityReportSchema } = await import("./contracts.js");
    const report = buildSuiteQualityReport({
      projectId: "p1",
      suite: "quality",
      tests: [ir({ id: "R-2", steps: [NAVIGATE, ASSERT_URL] })],
    });
    const parsed = suiteQualityReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);
  });
});
