import { migration0001Foundation } from "./0001_foundation.js";
import { migration0002JobsAudit } from "./0002_jobs_audit.js";
import { migration0003Elements } from "./0003_elements.js";

/** A numbered SQL migration. Ids sort lexicographically; never edit applied ones. */
export interface SqlMigration {
  id: string;
  sql: string;
}

const allMigrations: readonly SqlMigration[] = [
  migration0001Foundation,
  migration0002JobsAudit,
  migration0003Elements,
];

export function orderedMigrations(): SqlMigration[] {
  return [...allMigrations].sort((a, b) => a.id.localeCompare(b.id));
}

export { migration0001Foundation, migration0002JobsAudit, migration0003Elements };