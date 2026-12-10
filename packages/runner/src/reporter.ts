/**
 * Parser for the Playwright Test JSON reporter (instructions §16: runs are
 * ingested from real execution output — never invented).
 *
 * The reporter writes a single JSON document to stdout:
 * { config?, suites: Suite[], errors?, stats? } where each Suite may nest
 * further Suites (describe blocks) and holds Spec[]; each Spec holds Test[]
 * (one per project) and each Test holds Result[] (one per attempt).
 */

export type ParsedResultStatus = "passed" | "failed" | "flaky" | "skipped";

export interface ParsedSpecResult {
  /** Test IR id derived from the spec file name ("<suite>/<testId>.spec.ts"). */
  testId: string | null;
  /** Spec file path as reported by Playwright (relative to the project). */
  specFile: string | null;
  /** Full title: nested describe titles joined with " › " plus the test title. */
  title: string;
  projectName: string | null;
  status: ParsedResultStatus;
  /** Sum of every attempt's duration in milliseconds (null when unknown). */
  durationMs: number | null;
  /** Number of attempts executed. */
  attempts: number;
  /** Concatenated messages of the last failing attempt (null when passed). */
  error: string | null;
  /** Attachments collected across attempts (screenshots, traces, videos). */
  artifacts: Array<{ name: string | null; contentType: string | null; path: string | null }>;
}

export interface PlaywrightStats {
  startTime?: string;
  duration?: number;
  expected?: number;
  skipped?: number;
  unexpected?: number;
  flaky?: number;
}

export interface ParsedReport {
  stats: PlaywrightStats | null;
  results: ParsedSpecResult[];
}

export class RunReporterError extends Error {}

interface RawResult {
  duration?: number;
  status?: string;
  errors?: Array<{ message?: string } | string> | { message?: string } | null;
  error?: { message?: string } | null;
  attachments?: Array<{ name?: string; contentType?: string; path?: string }> | null;
}

interface RawTest {
  projectName?: string;
  status?: string;
  results?: RawResult[];
}

interface RawSpec {
  title?: string;
  file?: string;
  projectName?: string;
  tests?: RawTest[];
}

interface RawSuite {
  title?: string;
  file?: string;
  specs?: RawSpec[];
  suites?: RawSuite[];
}

interface RawReport {
  suites?: RawSuite[];
  stats?: PlaywrightStats;
}

/** Default mapping: "<...>/<testId>.spec.ts" -> testId (compiler convention). */
export function testIdFromSpecFile(file: string | null | undefined): string | null {
  if (file === null || file === undefined || file === "") return null;
  const base = file.split(/[\\/]/).pop() ?? file;
  const stem = base.replace(/\.spec\.(ts|js|mjs|cjs)$/, "");
  return stem === "" || stem === base ? null : stem;
}

function statusFromRawTest(raw: RawTest): ParsedResultStatus {
  switch (raw.status) {
    case "expected":
      return "passed";
    case "flaky":
      return "flaky";
    case "skipped":
      return "skipped";
    case "unexpected":
    case "interrupted":
      return "failed";
    default:
      // Unknown/missing status: infer from attempt results.
      if (raw.results === undefined || raw.results.length === 0) return "failed";
      const last = raw.results[raw.results.length - 1]!;
      if (last.status === "passed") return "passed";
      if (last.status === "skipped") return "skipped";
      if (raw.results.some((result) => result.status === "failed" || result.status === "timedOut")) return "flaky";
      return "failed";
  }
}

function messagesOf(result: RawResult): string[] {
  const messages: string[] = [];
  const push = (error: { message?: string } | string | null | undefined): void => {
    if (error === null || error === undefined) return;
    if (typeof error === "string") {
      if (error !== "") messages.push(error);
      return;
    }
    if (typeof error.message === "string" && error.message !== "") messages.push(error.message);
  };
  if (Array.isArray(result.errors)) {
    for (const entry of result.errors) push(entry);
  } else {
    push(result.errors);
  }
  push(result.error);
  return messages;
}

function isSpecFileTitle(title: string): boolean {
  return /\.spec\.(ts|js|mjs|cjs)$/.test(title);
}

function parseSpec(spec: RawSpec, suiteTitles: readonly string[], mapTestId: (file: string | null) => string | null): ParsedSpecResult[] {
  const file = spec.file ?? null;
  // The top-level suite title is the spec file path (sometimes backslashed on
  // Windows); it is not part of the human-readable test title.
  const describePrefix = suiteTitles.filter((title) => title !== "" && title !== file && !isSpecFileTitle(title));
  const fullTitle = [...describePrefix, spec.title ?? ""].filter((part) => part !== "").join(" › ");
  const tests = spec.tests ?? [];

  if (tests.length === 0) {
    // Spec without executed tests (e.g. all skipped at collection time).
    return [
      {
        testId: mapTestId(file),
        specFile: file,
        title: fullTitle,
        projectName: spec.projectName ?? null,
        status: "skipped",
        durationMs: null,
        attempts: 0,
        error: null,
        artifacts: [],
      },
    ];
  }

  return tests.map((test) => {
    const results = test.results ?? [];
    const durationMs = results.reduce((sum, result) => sum + (typeof result.duration === "number" ? result.duration : 0), 0);
    const lastFailure = [...results].reverse().find((result) => result.status === "failed" || result.status === "timedOut");
    const errorMessages = lastFailure !== undefined ? messagesOf(lastFailure) : [];
    const artifacts: ParsedSpecResult["artifacts"] = [];
    for (const result of results) {
      for (const attachment of result.attachments ?? []) {
        artifacts.push({
          name: attachment.name ?? null,
          contentType: attachment.contentType ?? null,
          path: attachment.path ?? null,
        });
      }
    }
    return {
      testId: mapTestId(file),
      specFile: file,
      title: fullTitle,
      projectName: test.projectName ?? spec.projectName ?? null,
      status: statusFromRawTest(test),
      durationMs: results.length > 0 ? durationMs : null,
      attempts: results.length,
      error: errorMessages.length > 0 ? errorMessages.join("\n") : null,
      artifacts,
    };
  });
}

function walkSuites(
  suites: readonly RawSuite[],
  titles: readonly string[],
  mapTestId: (file: string | null) => string | null,
  into: ParsedSpecResult[],
): void {
  for (const suite of suites) {
    // A spec inherits the full chain of its own suite titles.
    const ownTitles = suite.title !== undefined ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      into.push(...parseSpec(spec, ownTitles, mapTestId));
    }
    if (suite.suites !== undefined && suite.suites.length > 0) {
      walkSuites(suite.suites, ownTitles, mapTestId, into);
    }
  }
}

export interface ParseReportOptions {
  /** Maps a spec file path to a Test IR id (default: file stem convention). */
  mapTestId?: (file: string | null) => string | null;
}

/** Parses a Playwright JSON reporter document (stdout of `playwright test --reporter=json`). */
export function parsePlaywrightJsonReport(raw: string, options: ParseReportOptions = {}): ParsedReport {
  const mapTestId = options.mapTestId ?? testIdFromSpecFile;
  let document: unknown;
  try {
    document = JSON.parse(raw);
  } catch (error) {
    const snippet = raw.slice(0, 200).replace(/\s+/g, " ");
    throw new RunReporterError(`Playwright JSON report is not valid JSON: ${error instanceof Error ? error.message : String(error)} — starts with: ${snippet}`);
  }
  if (typeof document !== "object" || document === null || !Array.isArray((document as RawReport).suites)) {
    throw new RunReporterError("Playwright JSON report is missing the 'suites' array");
  }
  const report = document as RawReport;
  const results: ParsedSpecResult[] = [];
  walkSuites(report.suites ?? [], [], mapTestId, results);
  return { stats: report.stats ?? null, results };
}