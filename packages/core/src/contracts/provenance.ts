import { z } from "zod";

/**
 * Test Oracle Management (instructions §9): every expected result must declare
 * where it comes from. Observed behavior is NOT an approved expectation.
 */

export const provenanceSourceSchema = z.enum([
  "observed", // seen in the application under test (may be a bug!)
  "inferred", // derived by AI or algorithms, not verified
  "documented", // comes from requirements/docs/specs
  "approved", // explicitly validated by a QA
]);
export type ProvenanceSource = z.infer<typeof provenanceSourceSchema>;

export const provenanceSchema = z.object({
  source: provenanceSourceSchema,
  /** Reference to the justifying artifact (requirement id, rule, bug, etc.). */
  ref: z.string().min(1).optional(),
  note: z.string().min(1).optional(),
  /** When this provenance was recorded. */
  recordedAt: z.iso.datetime().optional(),
});
export type Provenance = z.infer<typeof provenanceSchema>;

/** Provenance values that require human approval before becoming assertions. */
export const PENDING_APPROVAL_SOURCES: readonly ProvenanceSource[] = ["observed", "inferred"];

export function requiresApproval(source: ProvenanceSource): boolean {
  return PENDING_APPROVAL_SOURCES.includes(source);
}