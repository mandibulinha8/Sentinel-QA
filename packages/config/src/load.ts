import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { ConfigError } from "@sentinelqa/core";
import { parseConfig, type SentinelConfig } from "./schema.js";

/**
 * Configuration loading (file + environment overrides).
 *
 * Resolution order:
 *  1. Explicit `file` option, or $SENTINELQA_CONFIG, or ./sentinelqa.config.json
 *  2. Environment overrides (SENTINELQA_DATA_DIR, SENTINELQA_LOG_LEVEL, ...)
 *  3. Zod validation with readable errors; dataDir resolved to an absolute path.
 */

export interface LoadConfigOptions {
  /** Explicit path to a JSON config file. */
  file?: string;
  /** Environment to read overrides from (defaults to process.env). */
  env?: NodeJS.ProcessEnv;
  /** Base directory for resolving relative paths (defaults to process.cwd()). */
  cwd?: string;
}

const DEFAULT_CONFIG_FILE_NAME = "sentinelqa.config.json";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function findConfigFile(options: LoadConfigOptions = {}): string | undefined {
  if (options.file) return options.file;
  const env = options.env ?? process.env;
  const fromEnv = env["SENTINELQA_CONFIG"];
  if (fromEnv) return fromEnv;
  const candidate = resolve(options.cwd ?? process.cwd(), DEFAULT_CONFIG_FILE_NAME);
  return existsSync(candidate) ? candidate : undefined;
}

function applyEnvOverrides(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...raw };

  const dataDir = env["SENTINELQA_DATA_DIR"];
  if (dataDir) merged.dataDir = dataDir;

  const logLevel = env["SENTINELQA_LOG_LEVEL"];
  if (logLevel) {
    merged.log = { ...(isPlainObject(merged.log) ? merged.log : {}), level: logLevel };
  }

  const serverPort = env["SENTINELQA_SERVER_PORT"];
  if (serverPort) {
    merged.server = { ...(isPlainObject(merged.server) ? merged.server : {}), port: Number(serverPort) };
  }

  const serverHost = env["SENTINELQA_SERVER_HOST"];
  if (serverHost) {
    merged.server = { ...(isPlainObject(merged.server) ? merged.server : {}), host: serverHost };
  }

  const headless = env["SENTINELQA_HEADLESS"];
  if (headless !== undefined) {
    merged.browser = {
      ...(isPlainObject(merged.browser) ? merged.browser : {}),
      headless: headless === "true" || headless === "1",
    };
  }

  return merged;
}

export function loadConfig(options: LoadConfigOptions = {}): SentinelConfig {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const file = findConfigFile(options);

  let raw: unknown = {};
  let baseDir = cwd;

  if (file !== undefined) {
    if (!existsSync(file)) {
      throw new ConfigError(`Config file not found: ${file}`);
    }
    try {
      raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    } catch (error) {
      throw new ConfigError(`Config file ${file} is not valid JSON: ${errorMessage(error)}`, {
        cause: error,
      });
    }
    baseDir = dirname(resolve(file));
  }

  if (!isPlainObject(raw)) {
    throw new ConfigError(
      file ? `Config file ${file} must contain a JSON object` : "Configuration must be a JSON object",
    );
  }

  const parsed = parseConfig(applyEnvOverrides(raw, env));
  if (!parsed.success) {
    const issues = parsed.issues
      .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
      .join("; ");
    throw new ConfigError(`Invalid configuration: ${issues}`, { details: parsed.issues });
  }

  const config = parsed.config;
  return {
    ...config,
    dataDir: isAbsolute(config.dataDir) ? config.dataDir : resolve(baseDir, config.dataDir),
  };
}

/** Reads the master key from the environment variable named by the config. */
export function resolveMasterKey(
  config: Pick<SentinelConfig, "security">,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const value = env[config.security.masterKeyEnv]?.trim();
  return value && value.length > 0 ? value : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}