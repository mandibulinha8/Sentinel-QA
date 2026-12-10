import { candidateKey, type LocatedCandidate } from "@sentinelqa/elements";
import type { GroundedTarget } from "./contracts.js";

/**
 * Registry integration (instructions §6, step 8: "Registrar el resultado para
 * reutilizarlo"): persists the grounded element identity into the Element
 * Registry so future builds reuse the stable locator instead of re-grounding.
 *
 * The repository surface is structural (the real @sentinelqa/db repository
 * satisfies it) so the visual package stays decoupled from persistence.
 */

export interface GroundedElementRegistry {
  getByLogicalId(projectId: string, logicalId: string): { id: string; candidates: LocatedCandidate[] } | undefined;
  create(input: {
    projectId: string;
    logicalId: string;
    description?: string | null;
    role?: string | null;
    accessibleName?: string | null;
    structuralContext?: Record<string, unknown> | null;
    attributes?: Record<string, string>;
    candidates?: unknown;
  }): unknown;
  update(
    id: string,
    patch: {
      description?: string | null;
      role?: string | null;
      accessibleName?: string | null;
      candidates?: unknown;
    },
  ): unknown;
}

export interface RegisterGroundedElementInput {
  registry: GroundedElementRegistry;
  projectId: string;
  /** Namespace prefix for the derived logical id (e.g. "profile"). */
  namespace?: string;
}

const VISUAL_NOTE = "Located via visual grounding";

function structuralContextOf(target: GroundedTarget): Record<string, unknown> | null {
  if (target.element === null) return null;
  const context: Record<string, unknown> = { tag: target.element.tag };
  if (target.element.type !== null) context["type"] = target.element.type;
  if (target.element.text !== null) context["textContent"] = target.element.text;
  if (Object.keys(target.element.attributes).length > 0) context["attributes"] = target.element.attributes;
  return context;
}

/**
 * Registers (or refreshes) a grounded element. Returns the logical id used.
 *
 * - With DOM candidates: registers them (provenance: visual grounding).
 * - Without any stable locator (canvas regions): registers an `ai` candidate
 *   carrying the description + visual grounding, so the identity is reusable
 *   and the target stays visibly coordinate-dependent (never runtime-resolved
 *   as a deterministic locator).
 */
export function registerGroundedElement(target: GroundedTarget, input: RegisterGroundedElementInput): string {
  const { registry, projectId } = input;
  const logicalId = target.logicalId ?? `${input.namespace ?? "visual"}.grounded`;

  const candidates: LocatedCandidate[] =
    target.candidates.length > 0
      ? target.candidates
      : [
          {
            candidate: { strategy: "ai", value: { description: target.description, grounding: "visual" } },
            meta: { rank: 0, source: "ai", note: VISUAL_NOTE },
          },
        ];

  const existing = registry.getByLogicalId(projectId, logicalId);
  if (existing !== undefined) {
    // Keep manually/recorder/discovery-sourced candidates; refresh visual ones.
    const kept = existing.candidates.filter((located) => located.meta.source !== "ai");
    const merged = [...kept];
    const seen = new Set(kept.map((located) => candidateKey(located.candidate)));
    for (const candidate of candidates) {
      const key = candidateKey(candidate.candidate);
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(candidate);
      }
    }
    registry.update(existing.id, {
      description: target.element?.accessibleName ?? target.description,
      role: target.element?.role ?? null,
      accessibleName: target.element?.accessibleName ?? null,
      candidates: merged,
    });
    return logicalId;
  }

  registry.create({
    projectId,
    logicalId,
    description: target.element?.accessibleName ?? target.description,
    role: target.element?.role ?? null,
    accessibleName: target.element?.accessibleName ?? null,
    structuralContext: structuralContextOf(target),
    attributes: target.element?.attributes ?? {},
    candidates,
  });
  return logicalId;
}
