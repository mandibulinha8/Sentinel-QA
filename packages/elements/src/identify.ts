/**
 * Logical identifier helpers (ADR-0006).
 *
 * Tests reference elements by logical id (e.g. "checkout.confirmButton").
 * These helpers validate that format and derive safe code identifiers for
 * generated Playwright projects.
 */

const LOGICAL_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)*$/;
const RESERVED_WORDS = new Set([
  "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do",
  "else", "enum", "export", "extends", "false", "finally", "for", "function", "if", "import",
  "in", "instanceof", "new", "null", "return", "super", "switch", "this", "throw", "true",
  "try", "typeof", "var", "void", "while", "with", "yield", "let", "undefined", "page", "test",
  "expect",
]);

export function isValidLogicalId(logicalId: string): boolean {
  return LOGICAL_ID_PATTERN.test(logicalId);
}

export function assertValidLogicalId(logicalId: string): void {
  if (!isValidLogicalId(logicalId)) {
    throw new Error(
      `Invalid element logical id "${logicalId}": expected dot-separated identifiers (e.g. "checkout.confirmButton")`,
    );
  }
}

/**
 * Converts a logical id to a safe TypeScript identifier:
 * "checkout.confirmButton" -> "checkout_confirmButton"
 */
export function logicalIdToIdentifier(logicalId: string): string {
  assertValidLogicalId(logicalId);
  const identifier = logicalId.replace(/\./g, "_");
  return RESERVED_WORDS.has(identifier) ? `${identifier}Element` : identifier;
}

/** Splits a logical id into its namespace segments. */
export function logicalIdSegments(logicalId: string): string[] {
  assertValidLogicalId(logicalId);
  return logicalId.split(".");
}