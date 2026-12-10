/**
 * Selector text helpers shared by the compiler (code generation) and the
 * browser engine (runtime locator construction).
 */

/** Escapes a value for use inside a CSS attribute selector (quoted). */
export function escapeCssAttributeValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

/** Builds `[attribute="value"]` with proper escaping. */
export function attributeSelector(attribute: string, value: string): string {
  return `[${attribute}="${escapeCssAttributeValue(value)}"]`;
}