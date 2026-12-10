/**
 * Fragile selector detection (ADR-0006 / instructions §5).
 *
 * Conservative heuristics: when `forbidFragile` is on, registration rejects
 * selectors that depend on generated classes, positions or structural XPath.
 * False negatives are acceptable (a human can still register them via an
 * explicit override); false positives would block legitimate work, so the
 * rules stay tight.
 */

export interface FragileFinding {
  rule: string;
  detail: string;
}

const NTH_PATTERN = /:nth-(child|of-type|last-child|last-of-type)\s*\(/i;
const CLASS_ATTR_PATTERN = /\[\s*class\s*[~|$*^]?=/i;
const XPATH_POSITION_PATTERN = /\[\s*(position|last)\s*\(\s*\)/i;
const XPATH_NUMERIC_PREDICATE = /\[\s*\d+\s*\]/;
const POSITIONAL_PARENT_PATTERN = /^\s*\(\s*\/\//;
const INDEX_CHAIN_PATTERN = />>\s*nth=/i;
const STYLED_ATTR_PATTERN = /\[\s*style\s*[~|$*^]?=/i;
const CLASS_TOKEN_PATTERN = /\.([A-Za-z_][A-Za-z0-9_-]*)/g;

/**
 * A class token looks machine-generated when it contains a CSS-modules-style
 * "__" separator or an alphanumeric run (4+ chars) mixing digits and letters
 * (hash-like suffixes: "x7f2a", "1k2j3l"). Legitimate names like
 * "btn-primary" or "text-xl" do not match.
 */
function hasGeneratedLook(token: string): boolean {
  if (token.includes("__")) return true;
  const runs = token.match(/[A-Za-z0-9]+/g) ?? [];
  return runs.some((run) => run.length >= 4 && /\d/.test(run) && /[A-Za-z]/.test(run));
}

function detectGeneratedClass(selector: string): boolean {
  for (const match of selector.matchAll(CLASS_TOKEN_PATTERN)) {
    const token = match[1];
    if (token !== undefined && hasGeneratedLook(token)) return true;
  }
  return false;
}

/** Returns findings for a CSS selector (empty array when acceptable). */
export function detectFragileCss(selector: string): FragileFinding[] {
  const findings: FragileFinding[] = [];

  if (NTH_PATTERN.test(selector)) {
    findings.push({ rule: "nth-position", detail: "positional selectors (:nth-child/:nth-of-type) are fragile" });
  }
  if (CLASS_ATTR_PATTERN.test(selector)) {
    findings.push({ rule: "class-attribute", detail: "class attribute selectors depend on styling, not semantics" });
  }
  if (detectGeneratedClass(selector)) {
    findings.push({ rule: "generated-class", detail: "class names look generated (hash/module suffixes)" });
  }
  if (STYLED_ATTR_PATTERN.test(selector)) {
    findings.push({ rule: "style-attribute", detail: "style attribute selectors depend on inline styling" });
  }
  return findings;
}

/** Returns findings for an XPath expression. */
export function detectFragileXPath(expression: string): FragileFinding[] {
  const findings: FragileFinding[] = [];
  if (
    XPATH_POSITION_PATTERN.test(expression) ||
    POSITIONAL_PARENT_PATTERN.test(expression) ||
    XPATH_NUMERIC_PREDICATE.test(expression)
  ) {
    findings.push({ rule: "xpath-position", detail: "positional XPath depends on document structure" });
  }
  return findings;
}

/**
 * Analyzes a selector of unknown dialect. XPath is detected by a leading "/"
 * or "//"; everything else is treated as CSS.
 */
export function detectFragile(selector: string): FragileFinding[] {
  const trimmed = selector.trim();
  if (trimmed.startsWith("/") || trimmed.startsWith("(")) {
    return detectFragileXPath(trimmed);
  }
  const findings = detectFragileCss(trimmed);
  if (INDEX_CHAIN_PATTERN.test(trimmed)) {
    findings.push({ rule: "index-chain", detail: "index-based selector chains are fragile" });
  }
  return findings;
}

export function isFragile(selector: string): boolean {
  return detectFragile(selector).length > 0;
}