import { AmbiguousElementError } from "@sentinelqa/core";
import { candidateKey, type LocatedCandidate, type LocatorCandidate, type LocatorStrategy } from "./candidates.js";
import { detectFragile } from "./fragile.js";

/**
 * Locator resolution policy engine (ADR-0006).
 *
 * Deterministic, pure functions. Validation against a live page happens in
 * the browser package; this module only orders candidates and detects
 * ambiguity — it never silently picks the first of several plausible ones.
 */

export interface LocatorPolicy {
  /** Strategies in strict priority order. "ai" is lowest and discovery-only. */
  enabledStrategies: LocatorStrategy[];
  /** What to do when several candidates tie at the top priority. */
  ambiguityPolicy: "flag" | "fail";
  /** Reject fragile selectors (generated classes, positions, structural XPath). */
  forbidFragile: boolean;
}

export type ResolutionStatus = "resolved" | "ambiguous" | "unresolvable";

export interface ResolutionResult {
  status: ResolutionStatus;
  /** The winning candidate, when status = "resolved". */
  candidate?: LocatedCandidate;
  /** All candidates tied at the top priority, when status = "ambiguous". */
  tied: LocatedCandidate[];
  reason?: string;
}

/** Candidates rejected by policy (fragile selectors, disabled strategies). */
export interface PolicyFilterResult {
  accepted: LocatedCandidate[];
  rejected: { candidate: LocatorCandidate; reasons: string[] }[];
}

/**
 * Filters candidates according to policy:
 * - drops strategies not enabled (or "ai" unless explicitly enabled),
 * - drops fragile selectors when forbidFragile is on,
 * - drops candidates whose values fail their strategy schema.
 */
export function filterCandidates(candidates: readonly LocatedCandidate[], policy: LocatorPolicy): PolicyFilterResult {
  const accepted: LocatedCandidate[] = [];
  const rejected: PolicyFilterResult["rejected"] = [];
  const seen = new Set<string>();

  for (const located of candidates) {
    const reasons: string[] = [];
    const { candidate } = located;

    if (!policy.enabledStrategies.includes(candidate.strategy)) {
      reasons.push(`strategy "${candidate.strategy}" is not enabled`);
    } else if (candidate.strategy === "ai" && !policy.enabledStrategies.includes("ai")) {
      reasons.push('ai-assisted resolution is disabled for runtime');
    }

    if (policy.forbidFragile) {
      if (candidate.strategy === "css") {
        for (const finding of detectFragile(candidate.value)) reasons.push(`${finding.rule}: ${finding.detail}`);
      }
      if (candidate.strategy === "attribute" && candidate.value.attribute === "class") {
        reasons.push("class attribute candidates are fragile");
      }
      if (candidate.strategy === "id" && detectFragile(`#${candidate.value}`).length > 0) {
        reasons.push("id value looks fragile");
      }
    }

    if (reasons.length > 0) {
      rejected.push({ candidate, reasons });
      continue;
    }

    const key = candidateKey(candidate);
    if (seen.has(key)) {
      reasons.push("duplicate of an earlier candidate");
      rejected.push({ candidate, reasons });
      continue;
    }
    seen.add(key);
    accepted.push(located);
  }

  return { accepted, rejected };
}

/**
 * Resolves the preferred candidate for an element.
 *
 * Order: strategy priority (policy), then rank within the strategy (higher
 * wins). Ties at the top are ambiguity, never a silent first-pick.
 */
export function resolveLocator(candidates: readonly LocatedCandidate[], policy: LocatorPolicy): ResolutionResult {
  if (candidates.length === 0) {
    return { status: "unresolvable", tied: [], reason: "element has no locator candidates" };
  }

  const { accepted, rejected } = filterCandidates(candidates, policy);

  if (accepted.length === 0) {
    const detail = rejected
      .map((entry) => `${entry.candidate.strategy}: ${entry.reasons.join("; ")}`)
      .join(" | ");
    return {
      status: "unresolvable",
      tied: [],
      reason: `no candidate passes policy${detail ? ` (rejected — ${detail})` : ""}`,
    };
  }

  const priorityOf = (candidate: LocatorCandidate): number => {
    const index = policy.enabledStrategies.indexOf(candidate.strategy);
    return index === -1 ? Number.MAX_SAFE_INTEGER : index;
  };

  let bestPriority = Number.MAX_SAFE_INTEGER;
  for (const located of accepted) {
    bestPriority = Math.min(bestPriority, priorityOf(located.candidate));
  }

  const atTopPriority = accepted.filter((located) => priorityOf(located.candidate) === bestPriority);

  if (atTopPriority.length === 1) {
    return { status: "resolved", candidate: atTopPriority[0], tied: [] };
  }

  // Several candidates share the top strategy: the highest rank wins alone;
  // equal ranks are a genuine tie.
  let bestRank = -Infinity;
  for (const located of atTopPriority) {
    bestRank = Math.max(bestRank, located.meta.rank);
  }
  const bestRanked = atTopPriority.filter((located) => located.meta.rank === bestRank);

  if (bestRanked.length === 1) {
    return { status: "resolved", candidate: bestRanked[0], tied: [] };
  }

  if (policy.ambiguityPolicy === "fail") {
    throw new AmbiguousElementError(
      `Ambiguous element: ${bestRanked.length} candidates tie at priority "${atTopPriority[0]!.candidate.strategy}"`,
      { details: bestRanked.map((located) => located.candidate) },
    );
  }

  return {
    status: "ambiguous",
    tied: bestRanked,
    reason: `${bestRanked.length} candidates tie at the top priority (strategy "${atTopPriority[0]!.candidate.strategy}", rank ${bestRank})`,
  };
}