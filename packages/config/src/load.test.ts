import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError } from "@sentinelqa/core";
import { DEFAULT_LOCATOR_STRATEGIES, parseConfig, type SentinelConfig } from "./schema.js";
import { findConfigFile, loadConfig, resolveMasterKey } from "./load.js";

let workDir: string;

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), "sentinelqa-config-"));
});

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true });
});

function mustParse(raw: unknown): SentinelConfig {
  const result = parseConfig(raw);
  if (!result.success) {
    throw new Error(`Unexpected parse failure: ${JSON.stringify(result.issues)}`);
  }
  return result.config;
}

describe("parseConfig defaults", () => {
  it("an empty object yields a fully defaulted config", () => {
    const config = mustParse({});
    expect(config.schemaVersion).toBe("1");
    expect(config.dataDir).toBe("./data");
    expect(config.log.level).toBe("info");
    expect(config.server).toEqual({ host: "127.0.0.1", port: 8080 });
    expect(config.browser.defaultBrowser).toBe("chromium");
    expect(config.browser.viewport).toEqual({ width: 1440, height: 900 });
    expect(config.locatorPolicy.enabledStrategies).toEqual([...DEFAULT_LOCATOR_STRATEGIES]);
    expect(config.locatorPolicy.allowAiAssisted).toBe(false);
    expect(config.budgets.maxConcurrentJobs).toBe(2);
    expect(config.ai.providers).toEqual([]);
    expect(config.ai.models).toEqual([]);
    expect(config.security.masterKeyEnv).toBe("SENTINELQA_MASTER_KEY");
    expect(config.security.allowGeneratedMasterKey).toBe(true);
  });

  it("fills nested section values while keeping provided ones", () => {
    const config = mustParse({
      server: { port: 9090 },
      browser: { viewport: { width: 800 } },
      locatorPolicy: { enabledStrategies: ["role", "label"] },
    });
    expect(config.server).toEqual({ host: "127.0.0.1", port: 9090 });
    expect(config.browser.viewport).toEqual({ width: 800, height: 900 });
    expect(config.locatorPolicy.enabledStrategies).toEqual(["role", "label"]);
    expect(config.locatorPolicy.ambiguityPolicy).toBe("flag");
  });

  it("rejects invalid values with readable issues", () => {
    const result = parseConfig({ server: { port: 99999 } });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.issues[0]!.path).toContain("port");
    }
  });

  it("rejects duplicate locator strategies", () => {
    const result = parseConfig({ locatorPolicy: { enabledStrategies: ["css", "css", "role"] } });
    expect(result.success).toBe(false);
  });

  it("validates AI provider/model wiring", () => {
    const provider = {
      id: "local",
      name: "Local",
      kind: "openai-compatible" as const,
      baseUrl: "http://localhost:11434/v1",
    };
    const valid = parseConfig({
      ai: {
        providers: [provider],
        models: [{ id: "m1", modelId: "llama3", providerId: "local", roles: ["reasoning"] }],
      },
    });
    expect(valid.success).toBe(true);

    // model referencing unknown provider
    const orphan = parseConfig({
      ai: { providers: [], models: [{ id: "m1", modelId: "llama3", providerId: "ghost", roles: ["reasoning"] }] },
    });
    expect(orphan.success).toBe(false);

    // defaultRoles referencing unknown model
    const badRole = parseConfig({ ai: { providers: [], models: [], defaultRoles: { reasoning: "nonexistent" } } });
    expect(badRole.success).toBe(false);

    // duplicate model ids
    const dupes = parseConfig({
      ai: {
        providers: [provider],
        models: [
          { id: "m", modelId: "a", providerId: "local", roles: ["light"] },
          { id: "m", modelId: "b", providerId: "local", roles: ["light"] },
        ],
      },
    });
    expect(dupes.success).toBe(false);
  });

  it("applies model capabilities defaults", () => {
    const config = mustParse({
      ai: {
        providers: [{ id: "p", name: "P", kind: "openai-compatible", baseUrl: "http://x/v1" }],
        models: [{ id: "m", modelId: "x", providerId: "p", roles: ["reasoning"] }],
      },
    });
    expect(config.ai.models[0]!.capabilities).toEqual({
      structuredOutput: "none",
      vision: false,
      toolCalling: false,
    });
  });
});

describe("loadConfig", () => {
  it("returns defaults when no file exists", () => {
    const config = loadConfig({ cwd: workDir, env: {} });
    expect(config.server.port).toBe(8080);
    expect(config.dataDir).toBe(join(workDir, "data"));
  });

  it("loads and merges a JSON file", () => {
    const file = join(workDir, "sentinelqa.config.json");
    writeFileSync(file, JSON.stringify({ server: { port: 9090 }, log: { level: "debug" } }));
    const config = loadConfig({ cwd: workDir, env: {} });
    expect(config.server.port).toBe(9090);
    expect(config.log.level).toBe("debug");
    expect(config.server.host).toBe("127.0.0.1"); // default kept
  });

  it("resolves dataDir relative to the config file location", () => {
    const sub = join(workDir, "cfg");
    mkdirSync(sub, { recursive: true });
    const file = join(sub, "sentinelqa.config.json");
    writeFileSync(file, JSON.stringify({ dataDir: "./runtime-data" }));
    const config = loadConfig({ file, env: {} });
    expect(config.dataDir).toBe(join(sub, "runtime-data"));
  });

  it("applies environment overrides on top of the file", () => {
    const file = join(workDir, "sentinelqa.config.json");
    writeFileSync(file, JSON.stringify({ server: { port: 9090 } }));
    const config = loadConfig({
      file,
      env: { SENTINELQA_SERVER_PORT: "7070", SENTINELQA_LOG_LEVEL: "warn", SENTINELQA_DATA_DIR: "./env-data" },
    });
    expect(config.server.port).toBe(7070);
    expect(config.log.level).toBe("warn");
    expect(config.dataDir).toBe(join(workDir, "env-data"));
  });

  it("finds the config file via SENTINELQA_CONFIG", () => {
    const file = join(workDir, "custom.json");
    writeFileSync(file, JSON.stringify({ server: { port: 6060 } }));
    expect(findConfigFile({ env: { SENTINELQA_CONFIG: file }, cwd: workDir })).toBe(file);
    expect(loadConfig({ env: { SENTINELQA_CONFIG: file }, cwd: workDir }).server.port).toBe(6060);
  });

  it("fails with ConfigError on missing, malformed or invalid config", () => {
    expect(() => loadConfig({ file: join(workDir, "nope.json"), env: {} })).toThrow(ConfigError);

    const malformed = join(workDir, "malformed.json");
    writeFileSync(malformed, "{ not json");
    expect(() => loadConfig({ file: malformed, env: {} })).toThrow(/not valid JSON/);

    const notObject = join(workDir, "array.json");
    writeFileSync(notObject, "[1,2,3]");
    expect(() => loadConfig({ file: notObject, env: {} })).toThrow(/JSON object/);

    const invalid = join(workDir, "invalid.json");
    writeFileSync(invalid, JSON.stringify({ budgets: { defaultMaxActions: -5 } }));
    expect(() => loadConfig({ file: invalid, env: {} })).toThrow(/Invalid configuration/);
  });
});

describe("resolveMasterKey", () => {
  it("reads the configured environment variable", () => {
    const config = mustParse({});
    expect(resolveMasterKey(config, { SENTINELQA_MASTER_KEY: "  key-1234567890  " })).toBe("key-1234567890");
    expect(resolveMasterKey(config, {})).toBeUndefined();
    expect(resolveMasterKey(config, { SENTINELQA_MASTER_KEY: "   " })).toBeUndefined();

    const custom = mustParse({ security: { masterKeyEnv: "MY_KEY" } });
    expect(resolveMasterKey(custom, { MY_KEY: "abc" })).toBe("abc");
  });
});