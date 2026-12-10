import type { LocatorCandidate } from "@sentinelqa/elements";
import { escapeCssAttributeValue } from "./util.js";

/**
 * Locator code generation (ADR-0003 / ADR-0006).
 *
 * Turns a resolved registry candidate into a Playwright locator expression.
 * The "ai" strategy is never compilable: runtime tests only use validated
 * deterministic locators.
 */

export class LocatorCodeError extends Error {}

const CSS_ID_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function attributeSelector(attribute: string, value: string): string {
  return `[${attribute}="${escapeCssAttributeValue(value)}"]`;
}

function json(value: string): string {
  return JSON.stringify(value);
}

/**
 * Generates the body of an element factory function `(page: Page): Locator`.
 * `page` is the parameter name used in generated elements.ts.
 */
export function locatorExpression(candidate: LocatorCandidate, testIdAttribute: string): string {
  switch (candidate.strategy) {
    case "testid": {
      const attribute = candidate.idAttribute ?? testIdAttribute;
      if (attribute === "data-testid" && !candidate.idAttribute) {
        return `page.getByTestId(${json(candidate.value)})`;
      }
      return `page.locator(${json(attributeSelector(attribute, candidate.value))})`;
    }
    case "role": {
      const { role, name, namePattern, exact } = candidate.value;
      if (name !== undefined) {
        const options = exact === true ? `, { name: ${json(name)}, exact: true }` : `, { name: ${json(name)} }`;
        return `page.getByRole(${json(role)}${options})`;
      }
      if (namePattern !== undefined) {
        try {
          new RegExp(namePattern); // validate the pattern compiles
        } catch (error) {
          throw new LocatorCodeError(`Invalid role namePattern "${namePattern}": ${errorMessage(error)}`);
        }
        const options =
          exact === true ? `, { name: new RegExp(${json(namePattern)}), exact: true }` : `, { name: new RegExp(${json(namePattern)}) }`;
        return `page.getByRole(${json(role)}${options})`;
      }
      return `page.getByRole(${json(role)})`;
    }
    case "label": {
      const options = candidate.value.exact === true ? `, { exact: true }` : "";
      return `page.getByLabel(${json(candidate.value.text)}${options})`;
    }
    case "id": {
      if (!CSS_ID_PATTERN.test(candidate.value)) {
        throw new LocatorCodeError(`Element id "${candidate.value}" is not CSS-safe`);
      }
      return `page.locator(${json(`#${candidate.value}`)})`;
    }
    case "attribute": {
      return `page.locator(${json(attributeSelector(candidate.value.attribute, candidate.value.value))})`;
    }
    case "css": {
      return `page.locator(${json(candidate.value)})`;
    }
    case "ai": {
      throw new LocatorCodeError("AI-assisted candidates cannot be compiled for deterministic execution");
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}