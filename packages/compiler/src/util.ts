import { createHash } from "node:crypto";

/** Compiler utilities: canonical hashing, naming and code emission helpers. */

/** Deterministic JSON: object keys sorted recursively, arrays keep order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortDeep(value));
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      result[key] = sortDeep(source[key]);
    }
    return result;
  }
  return value;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function hashCanonical(value: unknown): string {
  return sha256(canonicalJson(value));
}

/** Filesystem-safe slug for generated artifacts. */
export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "project";
}

/** Safe TypeScript identifier from an arbitrary string. */
export function toIdentifier(name: string, fallback = "item"): string {
  const identifier = name.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(identifier) ? identifier : `_${identifier}`;
}

/** JSON literal with deterministic formatting (2-space indent, stable order). */
export function jsonLiteral(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** Simple indentation-aware line builder for generated code. */
export class Code {
  readonly lines: string[] = [];
  #indent = 0;

  line(text = ""): void {
    this.lines.push(text.length > 0 ? `${"  ".repeat(this.#indent)}${text}` : "");
  }

  get indentLevel(): number {
    return this.#indent;
  }

  push(...texts: string[]): void {
    for (const text of texts) this.line(text);
  }

  run(body: () => void): void {
    body();
  }

  block(header: string, body: () => void): void {
    this.line(`${header} {`);
    this.#indent += 1;
    body();
    this.#indent -= 1;
    this.line("}");
  }

  /** Opens a brace block (if/else/try/...) without a closing counterpart. */
  open(header: string): void {
    this.line(`${header} {`);
    this.#indent += 1;
  }

  /** Opens a block whose header already contains its opening brace (e.g. forEach callbacks). */
  openRaw(header: string): void {
    this.line(header);
    this.#indent += 1;
  }

  /** Closes the brace block opened with `open`/`openRaw`, optionally with a suffix (e.g. ");"). */
  close(suffix = ""): void {
    this.#indent -= 1;
    this.line(`}${suffix}`);
  }

  /** Closes the current block and opens a sibling one (e.g. "} else {"). */
  closeOpen(suffix: string): void {
    this.#indent -= 1;
    this.line(`} ${suffix} {`);
    this.#indent += 1;
  }

  toString(): string {
    return `${this.lines.join("\n")}\n`;
  }
}