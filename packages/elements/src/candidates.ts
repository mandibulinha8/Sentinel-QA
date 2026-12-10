import { z } from "zod";

/**
 * Locator candidates (ADR-0006).
 *
 * A candidate describes how to locate one element with one strategy.
 * Strategies are priority-ordered by the resolution policy; candidates carry
 * metadata (rank, provenance, validation timestamp).
 */

export const locatorStrategySchema = z.enum(["testid", "role", "label", "id", "attribute", "css", "ai"]);
export type LocatorStrategy = z.infer<typeof locatorStrategySchema>;

export const testidCandidateSchema = z.object({
  strategy: z.literal("testid"),
  value: z.string().min(1),
  /** Overrides the project's test id attribute (default: data-testid). */
  idAttribute: z.string().min(1).optional(),
});

export const roleCandidateSchema = z
  .object({
    strategy: z.literal("role"),
    value: z.object({
      role: z.string().min(1),
      name: z.string().min(1).optional(),
      namePattern: z.string().min(1).optional(),
      exact: z.boolean().optional(),
    }),
  })
  .superRefine((candidate, ctx) => {
    const { name, namePattern } = candidate.value;
    if ((name === undefined) === (namePattern === undefined)) {
      ctx.addIssue({
        code: "custom",
        message: "role candidate requires exactly one of value.name / value.namePattern",
        path: ["value"],
      });
    }
  });

export const labelCandidateSchema = z.object({
  strategy: z.literal("label"),
  value: z.object({
    text: z.string().min(1),
    exact: z.boolean().optional(),
  }),
});

export const idCandidateSchema = z.object({
  strategy: z.literal("id"),
  value: z.string().min(1),
});

export const attributeCandidateSchema = z.object({
  strategy: z.literal("attribute"),
  value: z.object({
    attribute: z.string().min(1),
    value: z.string().min(1),
  }),
});

export const cssCandidateSchema = z.object({
  strategy: z.literal("css"),
  value: z.string().min(1),
});

/** AI-assisted candidate: discovery/maintenance only, never runtime-resolved. */
export const aiCandidateSchema = z.object({
  strategy: z.literal("ai"),
  value: z.object({
    description: z.string().min(1),
    grounding: z.enum(["dom", "visual"]).default("dom"),
  }),
});

export const locatorCandidateSchema = z.discriminatedUnion("strategy", [
  testidCandidateSchema,
  roleCandidateSchema,
  labelCandidateSchema,
  idCandidateSchema,
  attributeCandidateSchema,
  cssCandidateSchema,
  aiCandidateSchema,
]);
export type LocatorCandidate = z.infer<typeof locatorCandidateSchema>;

export const candidateSourceSchema = z.enum(["manual", "recorder", "discovery", "ai", "maintenance"]);

export const candidateMetaSchema = z.object({
  /** Priority within the same strategy (higher wins). Default 0. */
  rank: z.number().int().default(0),
  note: z.string().min(1).optional(),
  source: candidateSourceSchema.optional(),
  /** When this candidate was last validated against a live page. */
  validatedAt: z.iso.datetime().optional(),
});
export type CandidateMeta = z.infer<typeof candidateMetaSchema>;

export const locatedCandidateSchema = z.object({
  candidate: locatorCandidateSchema,
  // NOTE (Zod 4): .default() requires the OUTPUT shape; rank has an internal
  // default, so the full object is given here.
  meta: candidateMetaSchema.default({ rank: 0 }),
});
export type LocatedCandidate = z.infer<typeof locatedCandidateSchema>;

/** Structural context captured at registration time (semantic identity). */
export const structuralContextSchema = z.object({
  tag: z.string().min(1).optional(),
  type: z.string().min(1).optional(),
  textContent: z.string().optional(),
  formId: z.string().optional(),
  placeholder: z.string().optional(),
  attributes: z.record(z.string(), z.string()).optional(),
});
export type StructuralContext = z.infer<typeof structuralContextSchema>;

export function parseCandidate(raw: unknown): LocatorCandidate {
  return locatorCandidateSchema.parse(raw);
}

export function parseLocatedCandidate(raw: unknown): LocatedCandidate {
  return locatedCandidateSchema.parse(raw);
}

/** Stable string key for deduplication of equivalent candidates. */
export function candidateKey(candidate: LocatorCandidate): string {
  return JSON.stringify([candidate.strategy, candidate.value]);
}