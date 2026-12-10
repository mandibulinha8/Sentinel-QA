import { randomBytes } from "node:crypto";

/**
 * Identifier helpers (ADR-0001 / ADR-0005).
 *
 * Format: `<prefix>_<body>` where body is 24 characters of Crockford-like
 * base32 (no i, l, o, u) generated from 24 random bytes. One byte per
 * character with `% 32` is unbiased because 256 = 8 * 32.
 */

const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const BODY_LENGTH = 24;

export type IdPrefix =
  | "prj" // project
  | "env" // environment
  | "cred" // credential
  | "req" // requirement
  | "nd" // knowledge node
  | "kbe" // knowledge edge
  | "el" // element
  | "tc" // test case
  | "tst" // test (IR)
  | "flow" // reusable flow
  | "run" // test run
  | "job" // orchestrated job
  | "cor" // correlation id
  | "ai" // ai call record
  | "flt" // failure record
  | "rep" // repair proposal
  | "art" // artifact
  | "evt" // event / audit entry
  | "sess" // browser session
  | "rec" // recording session
  | "mod"; // module

const PREFIX_PATTERN = /^[a-z][a-z0-9]*$/;

/** Generates a new unique identifier with the given prefix. */
export function newId(prefix: IdPrefix | (string & {})): string {
  if (!PREFIX_PATTERN.test(prefix)) {
    throw new Error(`Invalid id prefix "${prefix}": expected lowercase alphanumeric`);
  }
  const bytes = randomBytes(BODY_LENGTH);
  let body = "";
  for (const byte of bytes) {
    body += ALPHABET.charAt(byte % 32);
  }
  return `${prefix}_${body}`;
}

/** Convenience: correlation ids tie every artifact of an intelligent task together. */
export function newCorrelationId(): string {
  return newId("cor");
}

/** Current time as an ISO-8601 UTC string (all persisted timestamps use this). */
export function nowIso(): string {
  return new Date().toISOString();
}