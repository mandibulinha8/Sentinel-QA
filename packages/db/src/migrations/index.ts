import { migration0001Foundation } from "./0001_foundation.js";
import { migration0002JobsAudit } from "./0002_jobs_audit.js";
import { migration0003Elements } from "./0003_elements.js";
import { migration0004TestRuns } from "./0004_test_runs.js";
import { migration0005AiCalls } from "./0005_ai_calls.js";
import { migration0006Knowledge } from "./0006_knowledge.js";
import { migration0007Tests } from "./0007_tests.js";
import { migration0008Design } from "./0008_design.js";
import { migration0009Maintenance } from "./0009_maintenance.js";

/** A numbered SQL migration. Ids sort lexicographically; never edit applied ones. */
export interface SqlMigration {
  id: string;
  sql: string;
}

const allMigrations: readonly SqlMigration[] = [
  migration0001Foundation,
  migration0002JobsAudit,
  migration0003Elements,
  migration0004TestRuns,
  migration0005AiCalls,
  migration0006Knowledge,
  migration0007Tests,
  migration0008Design,
  migration0009Maintenance,
];

export function orderedMigrations(): SqlMigration[] {
  return [...allMigrations].sort((a, b) => a.id.localeCompare(b.id));
}

export {
  migration0001Foundation,
  migration0002JobsAudit,
  migration0003Elements,
  migration0004TestRuns,
  migration0005AiCalls,
  migration0006Knowledge,
  migration0007Tests,
  migration0008Design,
  migration0009Maintenance,
};