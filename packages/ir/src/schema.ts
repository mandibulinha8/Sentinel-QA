import { z } from "zod";

/**
 * Test IR schemas (ADR-0003).
 *
 * The IR is the source of truth for platform-managed tests: declarative,
 * schema-validated, no arbitrary code. The escape hatch for scenarios that
 * cannot be expressed is the `script` step invoking explicitly trusted
 * TypeScript modules of the generated project.
 *
 * Recursive steps (`if`) use manually declared types plus an annotated
 * `stepSchema` to keep TypeScript inference acyclic.
 */

export const IR_SCHEMA_VERSION = "1" as const;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DOCUMENT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SUITE_NAME = /^[a-z0-9][a-z0-9-]*$/;

// ---------------------------------------------------------------------------
// Steps (non-recursive)
// ---------------------------------------------------------------------------

export const navigateStepSchema = z.object({
  kind: z.literal("navigate"),
  /** Page logical id from the Knowledge Base, or a URL (absolute or relative). */
  target: z.string().min(1),
  waitUntil: z.enum(["load", "domcontentloaded", "networkidle", "commit"]).optional(),
});

export const clickStepSchema = z.object({
  kind: z.literal("click"),
  element: z.string().min(1),
  button: z.enum(["left", "right", "middle"]).optional(),
  modifiers: z.array(z.enum(["Alt", "Control", "Meta", "Shift"])).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export const fillStepSchema = z.object({
  kind: z.literal("fill"),
  element: z.string().min(1),
  /** Template string; `{{variable}}` references are resolved at runtime. */
  value: z.string(),
});

export const selectStepSchema = z
  .object({
    kind: z.literal("select"),
    element: z.string().min(1),
    value: z.string().optional(),
    options: z.array(z.string()).min(1).optional(),
  })
  .superRefine((step, ctx) => {
    if ((step.value === undefined) === (step.options === undefined)) {
      ctx.addIssue({ code: "custom", message: "select step requires exactly one of value/options", path: ["value"] });
    }
  });

export const checkStepSchema = z.object({ kind: z.literal("check"), element: z.string().min(1) });
export const uncheckStepSchema = z.object({ kind: z.literal("uncheck"), element: z.string().min(1) });
export const hoverStepSchema = z.object({ kind: z.literal("hover"), element: z.string().min(1) });

export const pressKeyStepSchema = z.object({
  kind: z.literal("pressKey"),
  /** Playwright key syntax: "Enter", "Control+a", "ArrowDown", ... */
  key: z.string().min(1),
});

export const uploadStepSchema = z.object({
  kind: z.literal("upload"),
  element: z.string().min(1),
  files: z.array(z.string().min(1)).min(1),
});

export const waitForStepSchema = z
  .object({
    kind: z.literal("waitFor"),
    element: z.string().min(1).optional(),
    url: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    loadState: z.enum(["load", "domcontentloaded", "networkidle"]).optional(),
    state: z.enum(["visible", "hidden", "attached", "detached", "enabled", "disabled"]).default("visible"),
    timeoutMs: z.number().int().positive().optional(),
  })
  .superRefine((step, ctx) => {
    const targets = [step.element, step.url, step.text, step.loadState].filter((v) => v !== undefined);
    if (targets.length === 0) {
      ctx.addIssue({ code: "custom", message: "waitFor step requires one of element/url/text/loadState", path: ["element"] });
    }
  });

export const apiStepSchema = z.object({
  kind: z.literal("api"),
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).optional(),
  body: z.unknown().optional(),
  expectStatus: z.number().int().min(100).max(599).optional(),
  /** Variable name that receives the parsed JSON response body. */
  saveAs: z.string().regex(IDENTIFIER).optional(),
});

export const setVariableStepSchema = z.object({
  kind: z.literal("setVariable"),
  name: z.string().regex(IDENTIFIER),
  value: z.string(),
});

export const runFlowStepSchema = z.object({
  kind: z.literal("runFlow"),
  flow: z.string().min(1),
  /** Parameter values keyed by the flow's declared params. */
  with: z.record(z.string(), z.unknown()).optional(),
});

export const screenshotStepSchema = z.object({
  kind: z.literal("screenshot"),
  name: z.string().min(1).optional(),
});

export const scriptStepSchema = z.object({
  kind: z.literal("script"),
  /** Relative module path inside the generated project's trusted extensions dir. */
  module: z.string().min(1),
  fn: z.string().regex(IDENTIFIER),
  args: z.array(z.unknown()).optional(),
});

// ---------------------------------------------------------------------------
// Assertions (Test Oracle Management)
// ---------------------------------------------------------------------------

export const assertTargetSchema = z.union([
  z.object({ element: z.string().min(1) }).strict(),
  z.object({ value: z.object({ element: z.string().min(1) }).strict() }).strict(),
  z.object({ url: z.literal(true) }).strict(),
  z.object({ title: z.literal(true) }).strict(),
  z.object({ variable: z.string().regex(IDENTIFIER) }).strict(),
]);
export type AssertTarget = z.infer<typeof assertTargetSchema>;

export const assertCheckSchema = z.enum([
  "visible",
  "hidden",
  "enabled",
  "disabled",
  "equals",
  "contains",
  "matches",
  "count",
  "attribute",
  "defined",
  "truthy",
]);
export type AssertCheck = z.infer<typeof assertCheckSchema>;

const STATELESS_CHECKS = new Set<AssertCheck>(["visible", "hidden", "enabled", "disabled"]);
const BOOLEAN_VARIABLE_CHECKS = new Set<AssertCheck>(["defined", "truthy"]);

export const assertStepSchema = z
  .object({
    kind: z.literal("assert"),
    target: assertTargetSchema,
    check: assertCheckSchema,
    expected: z.union([z.string(), z.number(), z.boolean()]).optional(),
    /** Required when check = "attribute". */
    attributeName: z.string().min(1).optional(),
    timeoutMs: z.number().int().positive().optional(),
    /** Human-readable label used in reports. */
    description: z.string().min(1).optional(),
    /** Mandatory provenance: why this expectation holds (instructions §9). */
    provenance: z
      .object({
        source: z.enum(["observed", "inferred", "documented", "approved"]),
        ref: z.string().min(1).optional(),
        note: z.string().min(1).optional(),
      })
      .strict(),
  })
  .superRefine((step, ctx) => {
    const isElementTarget = "element" in step.target;
    const isValueTarget = "value" in step.target;
    const isUrlTarget = "url" in step.target;
    const isTitleTarget = "title" in step.target;
    const isVariableTarget = "variable" in step.target;

    if (STATELESS_CHECKS.has(step.check)) {
      if (!isElementTarget) {
        ctx.addIssue({ code: "custom", message: `check "${step.check}" requires an element target`, path: ["target"] });
      }
      if (step.expected !== undefined) {
        ctx.addIssue({ code: "custom", message: `check "${step.check}" does not take an expected value`, path: ["expected"] });
      }
      return;
    }

    if (BOOLEAN_VARIABLE_CHECKS.has(step.check)) {
      if (!isVariableTarget) {
        ctx.addIssue({ code: "custom", message: `check "${step.check}" requires a variable target`, path: ["target"] });
      }
      if (step.expected !== undefined) {
        ctx.addIssue({ code: "custom", message: `check "${step.check}" does not take an expected value`, path: ["expected"] });
      }
      return;
    }

    if (step.check === "count") {
      if (!isElementTarget) {
        ctx.addIssue({ code: "custom", message: 'check "count" requires an element target', path: ["target"] });
      }
      if (typeof step.expected !== "number") {
        ctx.addIssue({ code: "custom", message: 'check "count" requires a numeric expected value', path: ["expected"] });
      }
      return;
    }

    if (step.check === "attribute") {
      if (!isElementTarget) {
        ctx.addIssue({ code: "custom", message: 'check "attribute" requires an element target', path: ["target"] });
      }
      if (step.attributeName === undefined) {
        ctx.addIssue({ code: "custom", message: 'check "attribute" requires attributeName', path: ["attributeName"] });
      }
      if (step.expected === undefined) {
        ctx.addIssue({ code: "custom", message: 'check "attribute" requires expected', path: ["expected"] });
      }
      return;
    }

    // equals / contains / matches
    if (step.expected === undefined) {
      ctx.addIssue({ code: "custom", message: `check "${step.check}" requires expected`, path: ["expected"] });
    }
    const allowed = isElementTarget || isValueTarget || isUrlTarget || isTitleTarget || isVariableTarget;
    if (!allowed) {
      ctx.addIssue({ code: "custom", message: `check "${step.check}" has no valid target shape`, path: ["target"] });
    }
  });

// ---------------------------------------------------------------------------
// Step union (recursive via `if`)
// ---------------------------------------------------------------------------

export type NavigateStep = z.infer<typeof navigateStepSchema>;
export type ClickStep = z.infer<typeof clickStepSchema>;
export type FillStep = z.infer<typeof fillStepSchema>;
export type SelectStep = z.infer<typeof selectStepSchema>;
export type CheckStep = z.infer<typeof checkStepSchema>;
export type UncheckStep = z.infer<typeof uncheckStepSchema>;
export type HoverStep = z.infer<typeof hoverStepSchema>;
export type PressKeyStep = z.infer<typeof pressKeyStepSchema>;
export type UploadStep = z.infer<typeof uploadStepSchema>;
export type WaitForStep = z.infer<typeof waitForStepSchema>;
export type ApiStep = z.infer<typeof apiStepSchema>;
export type SetVariableStep = z.infer<typeof setVariableStepSchema>;
export type RunFlowStep = z.infer<typeof runFlowStepSchema>;
export type ScreenshotStep = z.infer<typeof screenshotStepSchema>;
export type ScriptStep = z.infer<typeof scriptStepSchema>;
export type AssertStep = z.infer<typeof assertStepSchema>;

/** Manually declared to break the inference cycle through nested steps. */
export interface IfStep {
  kind: "if";
  when: string;
  then: Step[];
  else?: Step[];
}

export type Step =
  | NavigateStep
  | ClickStep
  | FillStep
  | SelectStep
  | CheckStep
  | UncheckStep
  | HoverStep
  | PressKeyStep
  | UploadStep
  | WaitForStep
  | ApiStep
  | SetVariableStep
  | RunFlowStep
  | IfStep
  | ScreenshotStep
  | ScriptStep
  | AssertStep;

export const stepSchema: z.ZodType<Step> = z.discriminatedUnion("kind", [
  navigateStepSchema,
  clickStepSchema,
  fillStepSchema,
  selectStepSchema,
  checkStepSchema,
  uncheckStepSchema,
  hoverStepSchema,
  pressKeyStepSchema,
  uploadStepSchema,
  waitForStepSchema,
  apiStepSchema,
  setVariableStepSchema,
  runFlowStepSchema,
  // Recursive `if` step, inlined so it stays statically discriminable.
  z.object({
    kind: z.literal("if"),
    when: z.string().min(1),
    then: z.array(z.lazy(() => stepSchema)).min(1),
    else: z.array(z.lazy(() => stepSchema)).optional(),
  }),
  screenshotStepSchema,
  scriptStepSchema,
  assertStepSchema,
]);

// ---------------------------------------------------------------------------
// Test document
// ---------------------------------------------------------------------------

export const oracleModeSchema = z.enum(["requirement", "characterization", "exploratory", "invariant"]);

export const testMetadataSchema = z.object({
  confidence: z.number().min(0).max(1).optional(),
  generatedBy: z.enum(["ai", "recorder", "manual"]).default("manual"),
  approvedBy: z.string().min(1).optional(),
  correlationId: z.string().min(1).optional(),
  recordingId: z.string().min(1).optional(),
  notes: z.string().optional(),
});

export const testIrSchema = z
  .object({
    schemaVersion: z.literal(IR_SCHEMA_VERSION),
    /** Stable, human-readable id (e.g. "AUTH-003"). Never reuse or change it. */
    id: z.string().regex(DOCUMENT_ID, "Invalid test id"),
    name: z.string().min(1),
    /** Suite groups tests into files/folders (e.g. "auth"). */
    suite: z.string().regex(SUITE_NAME, "Invalid suite name"),
    /** Link to the originating test case, when the test came from the designer. */
    testCaseId: z.string().min(1).optional(),
    requirements: z.array(z.string().min(1)).default([]),
    priority: z.enum(["low", "medium", "high", "critical"]).default("medium"),
    tags: z.array(z.string().min(1)).default([]),
    oracleMode: oracleModeSchema.default("requirement"),
    /** Static variables available to templates. */
    variables: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
    /** Structured test data (seeds, payloads). */
    data: z.record(z.string(), z.unknown()).default({}),
    /** Parameterization rows: when present, the compiler emits one test per row. */
    matrix: z.array(z.record(z.string(), z.unknown())).min(1).optional(),
    /** Fixture names executed before the steps (see fixture catalog). */
    setup: z.array(z.string().regex(IDENTIFIER)).default([]),
    steps: z.array(stepSchema).min(1),
    /** Fixture names executed after the steps (always, even on failure). */
    teardown: z.array(z.string().regex(IDENTIFIER)).default([]),
    // NOTE (Zod 4): .default() requires a value matching the OUTPUT type;
    // generatedBy has an internal default, so the full object must be given.
    metadata: testMetadataSchema.default({ generatedBy: "manual" }),
  })
  .superRefine((test, ctx) => {
    const seenTags = new Set<string>();
    test.tags.forEach((tag, index) => {
      if (seenTags.has(tag)) {
        ctx.addIssue({ code: "custom", message: `Duplicate tag "${tag}"`, path: ["tags", index] });
      }
      seenTags.add(tag);
    });
    const seenSetup = new Set<string>();
    test.setup.forEach((name, index) => {
      if (seenSetup.has(name)) {
        ctx.addIssue({ code: "custom", message: `Duplicate setup fixture "${name}"`, path: ["setup", index] });
      }
      seenSetup.add(name);
    });
  });

// ---------------------------------------------------------------------------
// Reusable flows and fixtures
// ---------------------------------------------------------------------------

export const flowSchema = z.object({
  id: z.string().regex(DOCUMENT_ID, "Invalid flow id"),
  name: z.string().min(1),
  description: z.string().optional(),
  /** Parameter names usable as {{param}} inside the flow steps. */
  params: z.array(z.string().regex(IDENTIFIER)).default([]),
  steps: z.array(stepSchema).min(1),
});

export const fixtureSchema = z.object({
  name: z.string().regex(IDENTIFIER),
  description: z.string().optional(),
  scope: z.enum(["test", "suite"]).default("test"),
  /** Relative module path (trusted TypeScript) inside the fixtures source dir. */
  module: z.string().min(1),
  /** Exported function name of the module. */
  export: z.string().regex(IDENTIFIER),
});

export const fixtureCatalogSchema = z.array(fixtureSchema);

// ---------------------------------------------------------------------------
// Inferred document types
// ---------------------------------------------------------------------------

export type TestMetadata = z.infer<typeof testMetadataSchema>;
export type TestIr = z.infer<typeof testIrSchema>;
export type Flow = z.infer<typeof flowSchema>;
export type FixtureDefinition = z.infer<typeof fixtureSchema>;
export type FixtureCatalog = z.infer<typeof fixtureCatalogSchema>;
export type OracleMode = z.infer<typeof oracleModeSchema>;