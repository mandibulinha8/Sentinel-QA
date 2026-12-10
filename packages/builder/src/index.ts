export * from "./contracts.js";
export * from "./interpret.js";
export * from "./generate.js";
export * from "./classify.js";
export * from "./correct.js";
export * from "./quality.js";

import type { BuildContext, BuiltTest, UnbuiltCase } from "./contracts.js";
import { assembleTest, type AssembleOptions } from "./generate.js";
import { interpretCase, type CaseLike, type InterpretOptions } from "./interpret.js";

/**
 * One-stop builder entry point: interpret an approved case against the
 * retrieved knowledge context and assemble its Test IR. Returns an
 * `UnbuiltCase` when the case cannot be interpreted (missing knowledge, AI
 * failure without deterministic fallback, ...).
 */
export async function buildFromCase(
  testCase: CaseLike,
  context: BuildContext,
  options: { interpretation?: InterpretOptions; assemble?: AssembleOptions } = {},
): Promise<BuiltTest | UnbuiltCase> {
  const interpretation = await interpretCase(testCase, context, options.interpretation ?? {});
  if (interpretation === null) {
    return {
      testCaseId: testCase.id,
      reason:
        "The case could not be interpreted: no AI interpretation available and no deterministic template match " +
        "(missing element/page knowledge — explore or record the flow first)",
    };
  }
  try {
    return assembleTest(testCase, interpretation, context, options.assemble ?? {});
  } catch (error) {
    return {
      testCaseId: testCase.id,
      reason: `Assembled IR is invalid: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
