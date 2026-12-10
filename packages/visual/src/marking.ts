import { testIrSchema, type TestIr } from "@sentinelqa/ir";

/**
 * Visual-dependency marking (instructions §6): tests that rely on coordinate
 * interaction (canvas regions, locator-less elements) are potentially less
 * reproducible than DOM-driven tests. They are explicitly marked so reports,
 * flakiness analysis and maintenance can treat them differently.
 *
 * Marking is additive and idempotent: it never removes information and never
 * alters assertions/steps — only tags + a metadata note.
 */

export const VISUAL_DEPENDENT_TAG = "visual-dependent";

const VISUAL_NOTE = "Depends on visual grounding / coordinate interaction; potentially less reproducible than DOM-driven tests.";

/** True when the test already carries the visual-dependent marker. */
export function isVisualDependent(ir: TestIr): boolean {
  return ir.tags.includes(VISUAL_DEPENDENT_TAG);
}

/**
 * Returns a new IR marked as visual-dependent (idempotent). The document is
 * re-validated against the IR schema before being returned.
 */
export function markVisualDependent(ir: TestIr): TestIr {
  if (isVisualDependent(ir)) return ir;
  const marked = {
    ...ir,
    tags: [...ir.tags, VISUAL_DEPENDENT_TAG],
    metadata: {
      ...ir.metadata,
      notes: ir.metadata.notes === undefined || ir.metadata.notes === "" ? VISUAL_NOTE : `${ir.metadata.notes} ${VISUAL_NOTE}`,
    },
  };
  return testIrSchema.parse(marked);
}

/**
 * Removes the visual-dependent marker (idempotent). Used when a test is later
 * converted to DOM-driven interaction.
 */
export function unmarkVisualDependent(ir: TestIr): TestIr {
  if (!isVisualDependent(ir)) return ir;
  const notes = ir.metadata.notes;
  const cleanedNotes = notes === undefined ? undefined : notes.replace(VISUAL_NOTE, "").replace(/\s+/g, " ").trim();
  const marked = {
    ...ir,
    tags: ir.tags.filter((tag) => tag !== VISUAL_DEPENDENT_TAG),
    metadata: { ...ir.metadata, ...(cleanedNotes !== undefined && cleanedNotes !== "" ? { notes: cleanedNotes } : { notes: undefined }) },
  };
  return testIrSchema.parse(marked);
}
