import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ValidationError } from "@sentinelqa/core";
import type { TestRunsRepository } from "@sentinelqa/db";
import { parsePlaywrightJsonReport, type ParsedSpecResult, type PlaywrightStats } from "./reporter.js";

/**
 * Test runner (instructions §16): spawns the generated standalone Playwright
 * project with the JSON reporter, parses the real output and ingests it into
 * the database. Execution itself is 100% Playwright; this module only
 * orchestrates and persists.
 */

export interface RunnerCli {
  /** Executable (or script when combined with node via command/args). */
  command: string;
  /** Extra arguments prepended before the built-in `test` arguments. */
  args?: string[];
  /** Run through a shell (needed for `npx` on Windows). */
  shell?: boolean;
}

export interface RunSuiteOptions {
  /** Directory of the generated Playwright project. */
  projectDir: string;
  /** When provided, the run and its results are persisted. */
  repository?: TestRunsRepository;
  projectId?: string | null;
  /** Suite/file filter forwarded to `playwright test` as a positional argument. */
  suite?: string;
  headed?: boolean;
  /** Overall wall-clock limit in milliseconds; the process is killed when exceeded. */
  timeoutMs?: number;
  /** Full CLI override, e.g. { command: process.execPath, args: [cliJs, "test"] }. */
  cli?: RunnerCli;
  /** Extra environment variables for the child process. */
  env?: Record<string, string>;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}

export type RunOutcome = "finished" | "failed" | "cancelled";

export interface RunSuiteResult {
  /** Database run id (null when no repository was provided). */
  runId: string | null;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  outcome: RunOutcome;
  stats: PlaywrightStats | null;
  results: ParsedSpecResult[];
  stdout: string;
  stderr: string;
}

/** Cap for captured raw output (defensive; the JSON report is parsed separately). */
const MAX_CAPTURED_BYTES = 4 * 1024 * 1024;

/**
 * Resolves the CLI used to run the suite:
 * 1. explicit override;
 * 2. the generated project's local @playwright/test CLI (preferred: exact pin);
 * 3. `npx playwright test` (shell) as a fallback.
 */
export function resolveCli(projectDir: string, override?: RunnerCli): RunnerCli {
  if (override !== undefined) return override;
  const localCli = join(projectDir, "node_modules", "@playwright", "test", "cli.js");
  if (existsSync(localCli)) {
    return { command: process.execPath, args: [localCli, "test"] };
  }
  return { command: "npx", args: ["playwright", "test"], shell: true };
}

export async function runSuite(options: RunSuiteOptions): Promise<RunSuiteResult> {
  const projectDir = options.projectDir;
  if (!existsSync(projectDir)) {
    throw new ValidationError(`Project directory does not exist: ${projectDir}`);
  }

  const cli = resolveCli(projectDir, options.cli);
  const args: string[] = [...(cli.args ?? [])];
  // When the override does not already include the `test` subcommand, add it.
  const hasTestSubcommand = args.some((arg) => arg === "test");
  if (!hasTestSubcommand && cli.command !== "npx") args.push("test");
  args.push("--reporter=json");
  if (options.suite !== undefined) args.push(options.suite);
  if (options.headed === true) args.push("--headed");

  const child = spawn(cli.command, args, {
    cwd: projectDir,
    shell: cli.shell ?? false,
    env: { ...process.env, ...(options.env ?? {}) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  let timedOut = false;
  let killTimer: NodeJS.Timeout | undefined;

  if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
    killTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      // Escalate if the process ignores SIGTERM.
      const force = setTimeout(() => child.kill("SIGKILL"), 5000);
      force.unref();
      child.once("close", () => clearTimeout(force));
    }, options.timeoutMs);
  }

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    if (stdout.length < MAX_CAPTURED_BYTES) stdout += chunk;
    options.onStdout?.(chunk);
  });
  child.stderr.on("data", (chunk: string) => {
    if (stderr.length < MAX_CAPTURED_BYTES) stderr += chunk;
    options.onStderr?.(chunk);
  });

  const { exitCode, signal } = await new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, sig) => resolve({ exitCode: code, signal: sig }));
  });
  if (killTimer !== undefined) clearTimeout(killTimer);

  // Parse the JSON report (when we captured a complete document).
  let stats: PlaywrightStats | null = null;
  let results: ParsedSpecResult[] = [];
  const trimmed = stdout.trim();
  if (trimmed !== "" && !timedOut) {
    const parsed = parsePlaywrightJsonReport(trimmed);
    stats = parsed.stats;
    results = parsed.results;
  }

  const outcome: RunOutcome = timedOut ? "cancelled" : exitCode === 0 ? "finished" : "failed";

  let runId: string | null = null;
  if (options.repository !== undefined) {
    const run = options.repository.startRun({
      ...(options.projectId !== undefined ? { projectId: options.projectId } : {}),
      projectDir,
      ...(options.suite !== undefined ? { suiteFilter: options.suite } : {}),
    });
    runId = run.id;
    for (const result of results) {
      options.repository.addResult({
        runId: run.id,
        ...(result.testId !== null ? { testId: result.testId } : {}),
        ...(result.specFile !== null ? { specFile: result.specFile } : {}),
        title: result.title,
        ...(result.projectName !== null ? { projectName: result.projectName } : {}),
        status: result.status,
        durationMs: result.durationMs,
        attempts: result.attempts,
        ...(result.error !== null ? { error: result.error } : {}),
        artifacts: result.artifacts.length > 0 ? result.artifacts : null,
      });
    }
    options.repository.finishRun(run.id, { status: outcome, stats });
  }

  return { runId, exitCode, signal, timedOut, outcome, stats, results, stdout, stderr };
}