import { ForbiddenActionError } from "@sentinelqa/core";
import { attributeSelector, type LocatorCandidate } from "@sentinelqa/elements";
import { type Locator, type Page } from "playwright";
import { collectSemanticData } from "./inpage.js";
import type { CandidateValidation, ElementIdentity, ExpectedIdentity } from "./types.js";

/**
 * Some transpilers (tsx/esbuild with keepNames) inject `__name(fn, "label")`
 * calls into the in-page collector for its named helpers. Playwright
 * serializes only the collector's own source for `evaluate`, so those calls
 * would reference a helper missing in the browser. Defining a harmless
 * identity shim on the page makes the serialized collector self-contained;
 * it is a no-op when no such calls are injected (Vite/vitest, tsc dist).
 */
export async function ensureCollectorShim(page: Page): Promise<void> {
  await page.evaluate(() => {
    const scope = globalThis as Record<string, unknown>;
    if (scope["__name"] === undefined) {
      scope["__name"] = (target: unknown) => target;
    }
  });
}

/**
 * Runtime locator construction from registry candidates (ADR-0006).
 *
 * The compiler generates locator *code*; this module builds live Playwright
 * locators for discovery, validation and maintenance. The "ai" strategy is
 * refused here: runtime never uses AI-assisted resolution.
 */

export function buildLocator(page: Page, candidate: LocatorCandidate, testIdAttribute = "data-testid"): Locator {
  switch (candidate.strategy) {
    case "testid": {
      const attribute = candidate.idAttribute ?? testIdAttribute;
      if (attribute === "data-testid" && candidate.idAttribute === undefined) {
        return page.getByTestId(candidate.value);
      }
      return page.locator(attributeSelector(attribute, candidate.value));
    }
    case "role": {
      const { role, name, namePattern, exact } = candidate.value;
      const options: { name?: string | RegExp; exact?: boolean } = {};
      if (name !== undefined) options.name = name;
      if (namePattern !== undefined) options.name = new RegExp(namePattern);
      if (exact !== undefined) options.exact = exact;
      return page.getByRole(role as Parameters<Page["getByRole"]>[0], options);
    }
    case "label": {
      const options = candidate.value.exact === undefined ? undefined : { exact: candidate.value.exact };
      return page.getByLabel(candidate.value.text, options);
    }
    case "id": {
      return page.locator(`#${candidate.value}`);
    }
    case "attribute": {
      return page.locator(attributeSelector(candidate.value.attribute, candidate.value.value));
    }
    case "css": {
      return page.locator(candidate.value);
    }
    case "ai": {
      throw new ForbiddenActionError("AI-assisted resolution is not allowed at runtime (discovery/maintenance only)");
    }
  }
}

export interface ValidateCandidateOptions {
  testIdAttribute?: string;
  /** When provided, the matched element's role/name must match (semantic identity). */
  expectedIdentity?: ExpectedIdentity;
}

/**
 * Validates a candidate against a live page:
 * - uniqueness (exactly one match),
 * - semantic identity (role + accessible name), when expected values are given.
 *
 * Never picks "the first of many": more than one match is reported as
 * non-unique so the caller can flag ambiguity (ADR-0006).
 */
export async function validateCandidate(
  page: Page,
  candidate: LocatorCandidate,
  options: ValidateCandidateOptions = {},
): Promise<CandidateValidation> {
  const locator = buildLocator(page, candidate, options.testIdAttribute);
  const count = await locator.count();
  const expected = options.expectedIdentity ?? null;

  let identityMatch: boolean | null = null;
  let actual: ElementIdentity | null = null;

  if (expected !== null && count >= 1) {
    await ensureCollectorShim(page);
    actual = (await locator.first().evaluate(collectSemanticData, {
      mode: "identity",
    })) as ElementIdentity;
    identityMatch = identityMatches(expected, actual);
  }

  return { unique: count === 1, count, identityMatch, expected, actual };
}

function identityMatches(expected: ExpectedIdentity, actual: ElementIdentity): boolean {
  if (expected.role !== undefined) {
    const actualRole = actual.role ?? "";
    if (actualRole.toLowerCase() !== expected.role.toLowerCase()) return false;
  }
  if (expected.accessibleName !== undefined) {
    const actualName = (actual.accessibleName ?? "").trim();
    if (actualName !== expected.accessibleName.trim()) return false;
  }
  return true;
}