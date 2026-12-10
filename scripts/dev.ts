/**
 * Development entry point: API server + web UI.
 *
 * Run: pnpm dev
 *
 * - Loads configuration (optional sentinelqa.config.json + env overrides).
 * - Opens the SQLite database under dataDir (migrations applied).
 * - Wires repositories, the job manager and the AI service (when providers
 *   are configured); every AI call is persisted through the metrics sink.
 * - Serves the built web UI when apps/web/dist exists; otherwise spawns the
 *   Vite dev server (UI on http://localhost:5273, /api proxied here).
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { loadConfig } from "../packages/config/src/index.js";
import {
  closeDatabase,
  createAiCallsRepository,
  createCredentialsRepository,
  createDesignRepository,
  createElementsRepository,
  createJobsRepository,
  createMaintenanceRepository,
  createProjectsRepository,
  createTestRunsRepository,
  createTestsRepository,
  CryptoBox,
  loadOrCreateMasterKey,
  migrate,
  openDatabase,
} from "../packages/db/src/index.js";
import { createKbRepository } from "../packages/kb/src/index.js";
import { JobManager } from "../packages/runtime/src/index.js";
import { createApp } from "../packages/server/src/app.js";
import { registerExplorationHandler } from "../packages/server/src/jobs/exploration.js";
import { registerRecordingHandler } from "../packages/server/src/jobs/recording.js";
import { registerDesignHandler } from "../packages/server/src/jobs/design.js";
import { registerBuildHandler } from "../packages/server/src/jobs/build.js";
import { registerQualityHandler } from "../packages/server/src/jobs/quality.js";
import { registerMaintenanceHandler } from "../packages/server/src/jobs/maintenance.js";
import { createAiService } from "../packages/ai/src/index.js";

const ROOT = resolve(import.meta.dirname, "..");

async function main(): Promise<void> {
  const config = loadConfig({ cwd: ROOT });
  mkdirSync(config.dataDir, { recursive: true });
  const db = openDatabase(join(config.dataDir, "sentinelqa.sqlite"));
  migrate(db);

  const projects = createProjectsRepository(db);
  const jobs = createJobsRepository(db);
  const aiCalls = createAiCallsRepository(db);
  const kb = createKbRepository(db);
  const tests = createTestsRepository(db);
  const design = createDesignRepository(db);
  const elements = createElementsRepository(db, {
    enabledStrategies: config.locatorPolicy.enabledStrategies,
    ambiguityPolicy: config.locatorPolicy.ambiguityPolicy,
    forbidFragile: config.locatorPolicy.forbidFragile,
  });
  const maintenance = createMaintenanceRepository(db);
  const testRuns = createTestRunsRepository(db);

  // Testing credentials (phase 10 extension): secrets encrypted at rest with
  // the master key (env SENTINELQA_MASTER_KEY or data/master.key).
  const masterKey = loadOrCreateMasterKey(config.dataDir);
  const credentials = createCredentialsRepository(db, new CryptoBox(masterKey.key));

  const jobManager = new JobManager({
    jobs,
    maxConcurrentJobs: config.budgets.maxConcurrentJobs,
    budgets: {
      maxActions: config.budgets.defaultMaxActions,
      maxMinutes: config.budgets.defaultMaxMinutes,
      maxTokens: config.budgets.defaultMaxTokens,
      maxDepth: config.budgets.defaultMaxDepth,
    },
  });

  let aiService: ReturnType<typeof createAiService> | undefined;
  if (config.ai.providers.length > 0) {
    aiService = createAiService({
      config: config.ai,
      onCall: (metrics) => {
        aiCalls.record(metrics);
      },
    });
  }

  // Exploration job handler: deterministic core + optional AI reasoning +
  // optional authenticated exploration (project credentials).
  registerExplorationHandler(jobManager, { db, credentials, ...(aiService !== undefined ? { aiService } : {}) });
  // Recording job handler: live RecorderSession + conversion + persistence.
  registerRecordingHandler(jobManager, {
    db,
    policy: {
      enabledStrategies: config.locatorPolicy.enabledStrategies,
      ambiguityPolicy: config.locatorPolicy.ambiguityPolicy,
      forbidFragile: config.locatorPolicy.forbidFragile,
    },
  });
  // Design job handler: ingestion + deterministic techniques + optional AI.
  registerDesignHandler(jobManager, { db, ...(aiService !== undefined ? { aiService } : {}) });
  // Build job handler: approved cases → IR → compile → execute + bounded correction.
  registerBuildHandler(jobManager, {
    db,
    policy: {
      enabledStrategies: config.locatorPolicy.enabledStrategies,
      ambiguityPolicy: config.locatorPolicy.ambiguityPolicy,
      forbidFragile: config.locatorPolicy.forbidFragile,
    },
    ...(aiService !== undefined ? { aiService } : {}),
  });
  // Quality job handler: executed quality report per suite (static + flakiness + isolation).
  registerQualityHandler(jobManager, {
    db,
    policy: {
      enabledStrategies: config.locatorPolicy.enabledStrategies,
      ambiguityPolicy: config.locatorPolicy.ambiguityPolicy,
      forbidFragile: config.locatorPolicy.forbidFragile,
    },
  });
  // Maintenance job handler: diagnose failures + create reviewable repair proposals.
  registerMaintenanceHandler(jobManager, {
    db,
    policy: {
      enabledStrategies: config.locatorPolicy.enabledStrategies,
      ambiguityPolicy: config.locatorPolicy.ambiguityPolicy,
      forbidFragile: config.locatorPolicy.forbidFragile,
    },
  });

  const webDist = join(ROOT, "apps", "web", "dist");
  const hasBuiltUi = existsSync(join(webDist, "index.html"));
  const app = createApp(
    { config, projects, jobs, aiCalls, jobManager, kb, tests, elements, design, maintenance, testRuns, credentials },
    hasBuiltUi ? { staticDir: webDist } : {},
  );
  await jobManager.start();
  await app.listen({ host: config.server.host, port: config.server.port });
  console.log(`[sentinelqa] API server listening on http://${config.server.host}:${config.server.port}`);
  if (hasBuiltUi) {
    console.log(`[sentinelqa] serving built web UI from ${webDist}`);
  }

  let vite: ChildProcess | undefined;
  if (!hasBuiltUi) {
    vite = spawn("pnpm", ["--filter", "@sentinelqa/web", "dev"], {
      cwd: ROOT,
      shell: true,
      stdio: "inherit",
      env: { ...process.env, SENTINELQA_API: `http://127.0.0.1:${config.server.port}` },
    });
    console.log(`[sentinelqa] web dev server starting on http://localhost:5273 (proxy /api → http://127.0.0.1:${config.server.port})`);
  }

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[sentinelqa] ${signal} received — shutting down…`);
    vite?.kill();
    await app.close();
    await jobManager.stop();
    closeDatabase(db);
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});