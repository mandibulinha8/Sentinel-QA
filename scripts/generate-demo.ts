/**
 * Compiles the hand-written acceptance IR (scripts/acceptance-ir.ts) into a
 * browsable standalone Playwright project under generated/demo-project/
 * (gitignored) — for inspection, without installing or running anything.
 *
 * Run: pnpm generate:demo
 */

import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileProject } from "../packages/compiler/src/index.js";
import { ACCEPTANCE_ELEMENTS, ACCEPTANCE_TESTS } from "./acceptance-ir.js";

const ROOT = resolve(import.meta.dirname, "..");
const OUTPUT = join(ROOT, "generated", "demo-project");

async function main(): Promise<void> {
  rmSync(OUTPUT, { recursive: true, force: true });
  const result = await compileProject({
    projectName: "Reference App Demo",
    outputDir: OUTPUT,
    baseUrl: "http://localhost:5173",
    tests: [...ACCEPTANCE_TESTS],
    elements: [...ACCEPTANCE_ELEMENTS],
  });
  if (!result.ok) {
    for (const diagnostic of result.diagnostics) console.error(`[${diagnostic.severity}] ${diagnostic.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Generated project: ${OUTPUT}`);
  console.log(`Compiled tests:    ${result.compiledTests.join(", ")}`);
  console.log("Files written:");
  for (const file of [...result.writtenFiles].sort()) console.log(`  - ${file}`);
  console.log("");
  console.log("To run it for real:");
  console.log(`  cd generated/demo-project`);
  console.log(`  npm install && npx playwright test`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});