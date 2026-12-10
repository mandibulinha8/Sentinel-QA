import type { SemanticElement } from "@sentinelqa/browser";
import type { ExplorerSafety } from "./types.js";

/**
 * Safety policies for exploration (instructions §7: safe vs destructive
 * actions, authorization; §19: prompt-injection defense).
 *
 * The explorer only ever activates elements observed in the DOM. These
 * policies add a second, deterministic layer: anything matching a
 * destructive pattern or leaving the allowed origins is skipped, and the
 * reasoner (AI) can only reorder candidates the algorithm already vetted.
 */

export interface SafetyDecision {
  allowed: boolean;
  reason?: string;
}

/** Case-insensitive substring match of an element against destructive patterns. */
export function isDestructive(element: SemanticElement, patterns: readonly string[]): boolean {
  const haystack = [
    element.accessibleName ?? "",
    element.text ?? "",
    element.testId ?? "",
    element.id ?? "",
    element.name ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return patterns.some((pattern) => haystack.includes(pattern.toLowerCase()));
}

/** True when the URL stays inside one of the allowed origins. */
export function isAllowedUrl(url: string, allowedOrigins: readonly string[]): boolean {
  if (allowedOrigins.length === 0) return true;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return allowedOrigins.some((origin) => {
    try {
      return new URL(origin).origin === parsed.origin;
    } catch {
      return false;
    }
  });
}

/**
 * Decides whether an observed element may be activated during exploration.
 * Order: activatable role → not disabled → allowed origin (links) → not
 * destructive (unless explicitly authorized).
 */
export function classifyAction(
  element: SemanticElement,
  safety: ExplorerSafety,
  currentOrigin: string,
): SafetyDecision {
  const role = (element.role ?? "").toLowerCase();
  if (element.role === null || !safety.activatableRoles.includes(role)) {
    return { allowed: false, reason: `role "${element.role ?? "none"}" is not activatable` };
  }
  if (element.disabled) return { allowed: false, reason: "element is disabled" };
  if (!element.visible) return { allowed: false, reason: "element is not visible" };

  if (role === "link") {
    const href = element.href;
    if (href === null || href === "" || href.startsWith("javascript:")) {
      return { allowed: false, reason: "link has no navigable href" };
    }
    let target: string;
    try {
      // Fragment links (#/route, #section) resolve against the current origin:
      // same-origin by construction (SPA hash routing) and legitimate
      // exploration targets. They remain subject to the destructive and
      // origin policies below.
      target = new URL(href, currentOrigin).toString();
    } catch {
      return { allowed: false, reason: "unparseable href" };
    }
    if (!isAllowedUrl(target, safety.allowedOrigins ?? [currentOrigin])) {
      return { allowed: false, reason: "link leaves the allowed origins" };
    }
  }

  if (!safety.allowDestructive && isDestructive(element, safety.destructivePatterns)) {
    return { allowed: false, reason: "destructive action blocked by safety policy" };
  }

  return { allowed: true };
}
