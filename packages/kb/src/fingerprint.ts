import { hashCanonical } from "@sentinelqa/core";

/**
 * Layered state fingerprints (ADR-0005, instructions §7): a stable hash of
 * what makes a UI state *semantically* the same, ignoring configurable noise
 * (timestamps, random ids, tracking query params).
 *
 * Layers: URL (normalized query), title, headings (ordered), accessible
 * roles+names (sorted, order-independent) and form structures (sorted).
 * Raw normalized layer content is returned so callers can archive it for
 * recalculation without re-exploring.
 */

export interface FingerprintFormField {
  tag: string;
  type: string | null;
  name: string | null;
  label: string | null;
  required: boolean;
}

export interface FingerprintFormStructure {
  action: string | null;
  method: string | null;
  fields: FingerprintFormField[];
}

export interface FingerprintInput {
  url: string;
  title?: string | null;
  headings?: readonly string[];
  rolesNames?: ReadonlyArray<{ role: string | null; name: string | null }>;
  forms?: readonly FingerprintFormStructure[];
}

export interface FingerprintIgnoreOptions {
  /** Query parameter names to drop (session ids, cache busters, tracking…). */
  ignoreQueryParams?: readonly string[];
  /** Regex sources replaced before hashing (timestamps, random tokens…). */
  ignorePatterns?: readonly string[];
}

export interface StateFingerprintLayers {
  url: string;
  title: string | null;
  headings: string[];
  rolesNames: string[];
  forms: string[];
}

export interface StateFingerprint {
  hash: string;
  layers: StateFingerprintLayers;
}

const URL_BASE = "http://kb.local"; // origin is intentionally ignored (same app across hosts)

function compilePatterns(patterns: readonly string[] | undefined): RegExp[] {
  if (patterns === undefined) return [];
  const compiled: RegExp[] = [];
  for (const source of patterns) {
    try {
      compiled.push(new RegExp(source, "g"));
    } catch {
      // Invalid patterns are ignored by design: fingerprinting must not crash
      // exploration; callers validate their own configuration.
    }
  }
  return compiled;
}

function applyPatterns(value: string, patterns: readonly RegExp[]): string {
  let output = value;
  for (const pattern of patterns) {
    output = output.replace(pattern, "");
  }
  return output.trim().replace(/\s+/g, " ");
}

function normalizeUrl(url: string, ignoreQueryParams: readonly string[]): string {
  let parsed: URL;
  try {
    parsed = new URL(url, URL_BASE);
  } catch {
    return applyPatternsStatic(url, []);
  }
  const ignored = new Set(ignoreQueryParams);
  const query: string[] = [];
  parsed.searchParams.sort();
  for (const [key, value] of parsed.searchParams) {
    if (!ignored.has(key)) query.push(`${key}=${value}`);
  }
  const path = parsed.pathname === "/" ? "/" : parsed.pathname.replace(/\/+$/, "") || "/";
  const hash = parsed.hash === "" || parsed.hash === "#" ? "" : parsed.hash;
  return `${path}${query.length > 0 ? `?${query.sort().join("&")}` : ""}${hash}`;
}

// Small helper kept separate to avoid re-compiling patterns inside normalizeUrl.
const EMPTY_PATTERNS: RegExp[] = [];
function applyPatternsStatic(value: string, patterns: readonly RegExp[]): string {
  return applyPatterns(value, patterns);
}

function formDescriptors(forms: readonly FingerprintFormStructure[] | undefined, patterns: readonly RegExp[]): string[] {
  if (forms === undefined) return [];
  const descriptors: string[] = [];
  for (const form of forms) {
    const fields = form.fields
      .map((field) =>
        [
          field.tag.toLowerCase(),
          field.type?.toLowerCase() ?? "",
          field.name ?? "",
          applyPatterns(field.label ?? "", patterns),
          field.required ? "req" : "",
        ].join(":"),
      )
      .sort();
    descriptors.push(`${form.method?.toUpperCase() ?? ""}:${fields.join("|")}`);
  }
  return descriptors.sort();
}

/** Computes the layered state fingerprint for one UI state observation. */
export function computeStateFingerprint(input: FingerprintInput, options: FingerprintIgnoreOptions = {}): StateFingerprint {
  const patterns = compilePatterns(options.ignorePatterns);
  const ignoreQueryParams = options.ignoreQueryParams ?? [];

  const title = input.title === undefined || input.title === null ? null : applyPatterns(input.title, patterns);
  const headings = (input.headings ?? []).map((heading) => applyPatterns(heading, patterns)).filter((heading) => heading !== "");
  const rolesNames = (input.rolesNames ?? [])
    .map((entry) => {
      const role = entry.role?.toLowerCase().trim() ?? "";
      const name = applyPatterns(entry.name ?? "", patterns).toLowerCase();
      return `${role}:${name}`;
    })
    .filter((entry) => entry !== ":")
    .sort();
  const forms = formDescriptors(input.forms, patterns);
  const url = normalizeUrl(input.url, ignoreQueryParams);

  const layers: StateFingerprintLayers = { url, title, headings, rolesNames, forms };
  return { hash: hashCanonical(layers), layers };
}