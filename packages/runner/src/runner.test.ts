import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, openDatabase, createTestRunsRepository } from "@sentinelqa/db";
import { parsePlaywrightJsonReport, testIdFromSpecFile, RunReporterError } from "./reporter.js";
import { resolveCli, runSuite } from "./runner.js";

/**
 * Runner tests use deterministic fake CLIs (small node scripts) instead of a
 * real browser: the unit under test is orchestration + ingestion, and the
 * external boundary (Playwright) is stubbed at the process level with real
 * stdout/exit codes — no mocked internals.
 */

const REPORT_JSON = JSON.stringify({
  config: { rootDir: "project", projects: [{ name: "chromium" }] },
  suites: [
    {
      title: "auth/AUTH-001.spec.ts",
      file: "auth/AUTH-001.spec.ts",
      specs: [
        {
          title: "Login with valid credentials",
          file: "auth/AUTH-001.spec.ts",
          projectName: "chromium",
          ok: true,
          tests: [
            {
              projectId: "chromium",
              projectName: "chromium",
              status: "expected",
              results: [{ duration: 1200, status: "passed" }],
            },
          ],
        },
      ],
    },
    {
      title: "auth/AUTH-002.spec.ts",
      file: "auth/AUTH-002.spec.ts",
      specs: [
        {
          title: "Flaky submit",
          file: "auth/AUTH-002.spec.ts",
          tests: [
            {
              projectName: "chromium",
              status: "flaky",
              results: [
                { duration: 500, status: "failed", errors: [{ message: "locator resolved to 2 elements" }] },
                { duration: 700, status: "passed" },
              ],
            },
          ],
        },
        {
          title: "Skipped test",
          file: "auth/AUTH-002.spec.ts",
          tests: [{ projectName: "chromium", status: "skipped", results: [] }],
        },
      ],
      suites: [
        {
          title: "Matrix",
          specs: [
            {
              title: "row test",
              file: "auth/AUTH-002.spec.ts",
              tests: [
                {
                  projectName: "chromium",
                  status: "expected",
                  results: [{ duration: 300, status: "passed" }],
                },
              ],
            },
          ],
        },
      ],
    },
    {
      title: "crm/CRM-010.spec.ts",
      file: "crm/CRM-010.spec.ts",
      specs: [
        {
          title: "Create customer shows duplicate email error",
          file: "crm/CRM-010.spec.ts",
          tests: [
            {
              projectName: "chromium",
              status: "unexpected",
              results: [
                {
                  duration: 2100,
                  status: "failed",
                  errors: [{ message: "expect(received).toContainText(expected)" }],
                  attachments: [{ name: "screenshot", contentType: "image/png", path: "test-results/shot.png" }],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
  errors: [],
  stats: {
    startTime: "2026-12-10T10:00:00.000Z",
    duration: 5400.5,
    expected: 1,
    skipped: 1,
    unexpected: 1,
    flaky: 1,
  },
});

describe("parsePlaywrightJsonReport", () => {
  it("maps statuses, titles, durations, errors and artifacts", () => {
    const { stats, results } = parsePlaywrightJsonReport(REPORT_JSON);

    expect(stats?.unexpected).toBe(1);
    expect(results).toHaveLength(5);

    const auth001 = results.find((r) => r.specFile === "auth/AUTH-001.spec.ts")!;
    expect(auth001.testId).toBe("AUTH-001");
    expect(auth001.status).toBe("passed");
    expect(auth001.durationMs).toBe(1200);
    expect(auth001.attempts).toBe(1);
    expect(auth001.error).toBeNull();

    const flaky = results.find((r) => r.title === "Flaky submit")!;
    expect(flaky.status).toBe("flaky");
    expect(flaky.attempts).toBe(2);
    expect(flaky.durationMs).toBe(1200);
    expect(flaky.error).toBe("locator resolved to 2 elements");

    const skipped = results.find((r) => r.title === "Skipped test")!;
    expect(skipped.status).toBe("skipped");
    expect(skipped.attempts).toBe(0);
    expect(skipped.durationMs).toBeNull();

    const failed = results.find((r) => r.testId === "CRM-010")!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe("expect(received).toContainText(expected)");
    expect(failed.artifacts).toEqual([{ name: "screenshot", contentType: "image/png", path: "test-results/shot.png" }]);
  });

  it("joins nested describe titles and skips the file title", () => {
    const { results } = parsePlaywrightJsonReport(REPORT_JSON);
    const matrix = results.find((r) => r.title.includes("row test"))!;
    expect(matrix.title).toBe("Matrix › row test");
  });

  it("ignores backslashed spec-file suite titles (Windows paths)", () => {
    const report = JSON.stringify({
      suites: [
        {
          title: "auth\\AUTH-009.spec.ts",
          file: "auth/AUTH-009.spec.ts",
          specs: [
            {
              title: "Some test",
              file: "auth/AUTH-009.spec.ts",
              tests: [{ status: "expected", results: [{ duration: 10, status: "passed" }] }],
            },
          ],
        },
      ],
    });
    const { results } = parsePlaywrightJsonReport(report);
    expect(results).toHaveLength(1);
    expect(results[0]!.title).toBe("Some test");
    expect(results[0]!.testId).toBe("AUTH-009");
  });

  it("derives test ids from spec file names and supports custom mapping", () => {
    expect(testIdFromSpecFile("tests/auth/AUTH-003.spec.ts")).toBe("AUTH-003");
    expect(testIdFromSpecFile("auth\\AUTH-003.spec.ts")).toBe("AUTH-003");
    expect(testIdFromSpecFile(null)).toBeNull();

    const { results } = parsePlaywrightJsonReport(REPORT_JSON, {
      mapTestId: (file) => (file === null ? null : `mapped:${file}`),
    });
    expect(results[0]!.testId).toBe("mapped:auth/AUTH-001.spec.ts");
  });

  it("rejects invalid documents", () => {
    expect(() => parsePlaywrightJsonReport("not json")).toThrow(RunReporterError);
    expect(() => parsePlaywrightJsonReport(JSON.stringify({ noSuites: true }))).toThrow(RunReporterError);
  });
});

describe("runSuite", () => {
  let workDir: string;
  let fakeCli: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "sentinelqa-runner-"));

    fakeCli = join(workDir, "fake-cli.js");
    writeFileSync(
      fakeCli,
      [
        "import { readFileSync } from 'node:fs';",
        "const mode = process.env['FAKE_MODE'] ?? 'report';",
        "if (mode === 'report') {",
        "  process.stdout.write(readFileSync(process.env['FAKE_REPORT_PATH'], 'utf8'));",
        "  process.exit(Number(process.env['FAKE_EXIT_CODE'] ?? '1'));",
        "} else if (mode === 'hang') {",
        "  setTimeout(() => process.exit(0), 60_000);",
        "}",
        "",
      ].join("\n"),
    );

    // A minimal "project" directory for the runner.
    mkdirSync(join(workDir, "project"), { recursive: true });
    writeFileSync(join(workDir, "project", "playwright.config.ts"), "export default {};\n");
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  function fakeCliOptions(overrides: Record<string, string> = {}): { cli: { command: string; args: string[] }; env: Record<string, string> } {
    return {
      cli: { command: process.execPath, args: [fakeCli] },
      env: {
        FAKE_REPORT_PATH: join(workDir, "report.json"),
        ...overrides,
      },
    };
  }

  it("runs a failing suite, parses results and ingests them into the db", async () => {
    writeFileSync(join(workDir, "report.json"), REPORT_JSON);
    const db = openDatabase();
    migrate(db);
    const repository = createTestRunsRepository(db);
    const { cli, env } = fakeCliOptions({ FAKE_EXIT_CODE: "1" });

    const result = await runSuite({
      projectDir: join(workDir, "project"),
      repository,
      projectId: null,
      cli,
      env,
    });

    expect(result.exitCode).toBe(1);
    expect(result.outcome).toBe("failed");
    expect(result.timedOut).toBe(false);
    expect(result.results).toHaveLength(5);
    expect(result.stats?.expected).toBe(1);

    // Persisted run + results.
    expect(result.runId).not.toBeNull();
    const run = repository.getRun(result.runId!);
    expect(run?.status).toBe("failed");
    expect(run?.finishedAt).not.toBeNull();
    const stored = repository.listResults(result.runId!);
    expect(stored).toHaveLength(5);
    expect(stored.map((r) => r.status).sort()).toEqual(["failed", "flaky", "passed", "passed", "skipped"]);
    const failedStored = stored.find((r) => r.testId === "CRM-010");
    expect(failedStored?.error).toContain("toContainText");
    expect(failedStored?.artifacts).toEqual([{ name: "screenshot", contentType: "image/png", path: "test-results/shot.png" }]);
    db.close();
  });

  it("marks successful runs as finished", async () => {
    const db = openDatabase();
    migrate(db);
    const repository = createTestRunsRepository(db);
    const { cli, env } = fakeCliOptions({ FAKE_EXIT_CODE: "0" });

    const result = await runSuite({
      projectDir: join(workDir, "project"),
      repository,
      suite: "auth",
      cli,
      env,
    });

    expect(result.outcome).toBe("finished");
    const run = repository.getRun(result.runId!);
    expect(run?.status).toBe("finished");
    expect(run?.suiteFilter).toBe("auth");
    db.close();
  });

  it("cancels runs that exceed the wall-clock timeout", async () => {
    const db = openDatabase();
    migrate(db);
    const repository = createTestRunsRepository(db);
    const { cli, env } = fakeCliOptions({ FAKE_MODE: "hang" });

    const result = await runSuite({
      projectDir: join(workDir, "project"),
      repository,
      timeoutMs: 400,
      cli,
      env,
    });

    expect(result.timedOut).toBe(true);
    expect(result.outcome).toBe("cancelled");
    expect(result.results).toHaveLength(0);
    const run = repository.getRun(result.runId!);
    expect(run?.status).toBe("cancelled");
    db.close();
  });

  it("rejects missing project directories", async () => {
    await expect(runSuite({ projectDir: join(workDir, "does-not-exist") })).rejects.toThrow(/does not exist/);
  });
});

describe("resolveCli", () => {
  let workDir: string;

  beforeAll(() => {
    workDir = mkdtempSync(join(tmpdir(), "sentinelqa-cli-"));
  });

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it("prefers the project-local playwright CLI when installed", () => {
    const cliDir = join(workDir, "with-cli", "node_modules", "@playwright", "test");
    mkdirSync(cliDir, { recursive: true });
    const cliJs = join(cliDir, "cli.js");
    writeFileSync(cliJs, "// stub\n");

    const cli = resolveCli(join(workDir, "with-cli"));
    expect(cli.command).toBe(process.execPath);
    expect(cli.args).toEqual([cliJs, "test"]);
    expect(existsSync(cliJs)).toBe(true);
  });

  it("falls back to npx through a shell", () => {
    const cli = resolveCli(join(workDir, "empty-project"));
    expect(cli.command).toBe("npx");
    expect(cli.args).toEqual(["playwright", "test"]);
    expect(cli.shell).toBe(true);
  });

  it("honors explicit overrides", () => {
    const override = { command: "my-runner", args: ["go"] };
    expect(resolveCli(workDir, override)).toBe(override);
  });
});