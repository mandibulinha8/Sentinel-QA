import { ValidationError } from "@sentinelqa/core";

/**
 * Template engine for the Test IR (ADR-0003).
 *
 * Templates are strings containing `{{path.to.value}}` references. Only
 * variable references are supported — there is no expression language.
 * Resolution happens at runtime inside the generated Playwright project;
 * this module is the shared reference implementation (and is used by the
 * compiler for static validation).
 */

export const TEMPLATE_PATTERN = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g;

export class TemplateError extends ValidationError {
  constructor(message: string, readonly refs: string[]) {
    super(message);
  }
}

/** Returns every `{{ref}}` present in a template, in order, deduplicated. */
export function extractTemplateRefs(template: string): string[] {
  const refs: string[] = [];
  const seen = new Set<string>();
  for (const match of template.matchAll(TEMPLATE_PATTERN)) {
    const ref = match[1];
    if (ref !== undefined && !seen.has(ref)) {
      seen.add(ref);
      refs.push(ref);
    }
  }
  return refs;
}

/** Resolves a dot-separated path ("user.email") against a context object. */
export function resolvePath(root: unknown, path: string): unknown {
  const segments = path.split(".");
  let current: unknown = root;
  for (const segment of segments) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "";
  return JSON.stringify(value);
}

/**
 * Renders a template against a context. Throws TemplateError listing the
 * unresolved references (missing keys are an error, never silent empties).
 */
export function renderTemplate(template: string, context: Record<string, unknown>): string {
  const missing: string[] = [];
  const output = template.replace(TEMPLATE_PATTERN, (match, ref: string) => {
    const value = resolvePath(context, ref);
    if (value === undefined) {
      missing.push(ref);
      return match;
    }
    return stringify(value);
  });
  if (missing.length > 0) {
    throw new TemplateError(`Unresolved template references: ${missing.map((r) => `{{${r}}}`).join(", ")}`, missing);
  }
  return output;
}

/**
 * Renders every string leaf of an arbitrary value (used for api bodies,
 * headers, data payloads, etc.). Arrays and objects are traversed.
 */
export function renderDeep(value: unknown, context: Record<string, unknown>): unknown {
  if (typeof value === "string") return renderTemplate(value, context);
  if (Array.isArray(value)) return value.map((item) => renderDeep(item, context));
  if (value !== null && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = renderDeep(item, context);
    }
    return result;
  }
  return value;
}

/**
 * Coerces a resolved value to boolean for `if.when` conditions.
 * Accepts real booleans, "true"/"false" strings (case-insensitive) and 1/0.
 * Anything else is an error (deterministic behavior over guesswork).
 */
export function coerceBoolean(value: unknown, ref: string): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
    throw new TemplateError(`Condition {{${ref}}} resolved to number ${value}; expected boolean-like`, [ref]);
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
  }
  throw new TemplateError(`Condition {{${ref}}} is not boolean-like`, [ref]);
}