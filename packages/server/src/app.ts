import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import Fastify, { type FastifyInstance } from "fastify";
import { errorHandler } from "./errors.js";
import { registerAiActivityRoutes } from "./routes/ai-activity.js";
import { registerCredentialRoutes } from "./routes/credentials.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerDesignRoutes } from "./routes/design.js";
import { registerMaintenanceRoutes } from "./routes/maintenance.js";
import { registerDashboardRoutes } from "./routes/dashboard.js";
import { registerKnowledgeRoutes } from "./routes/knowledge.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { registerRecordingRoutes } from "./routes/recording.js";
import { registerTestsRoutes } from "./routes/tests.js";
import { buildSettingsView } from "./settings-view.js";
import type { ServerDeps } from "./types.js";

const MIME_BY_EXTENSION: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".map": "application/json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * SentinelQA API server (Fastify). The app layer owns the database, the job
 * manager and the AI service; this module only wires HTTP routes.
 *
 * Phase 2 surface: projects, settings, jobs (list/submit/control/events/
 * trace export), ai-activity and the SSE event stream. Optionally serves a
 * built web UI (SPA fallback) from `staticDir`.
 */
export interface CreateAppOptions {
  /** Directory with the built web UI; unknown non-API paths fall back to index.html. */
  staticDir?: string;
}

export function createApp(deps: ServerDeps, options: CreateAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: false, // structured logging goes through the injected pino logger
    bodyLimit: 4 * 1024 * 1024,
  });

  app.setErrorHandler(errorHandler);

  app.get("/api/health", async () => ({
    status: "ok",
    service: "sentinelqa-server",
    time: new Date().toISOString(),
  }));

  app.get("/api/settings", async () => buildSettingsView(deps.config));

  registerProjectRoutes(app, deps);
  registerJobRoutes(app, deps);
  registerAiActivityRoutes(app, deps);
  registerCredentialRoutes(app, deps);
  registerEventRoutes(app, deps);
  registerKnowledgeRoutes(app, deps);
  registerRecordingRoutes(app, deps);
  registerTestsRoutes(app, deps);
  registerDesignRoutes(app, deps);
  registerMaintenanceRoutes(app, deps);
  registerDashboardRoutes(app, deps);

  const staticDir = options.staticDir;
  if (staticDir !== undefined && existsSync(staticDir)) {
    const root = resolve(staticDir);
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith("/api/")) {
        void reply
          .status(404)
          .send({ error: { code: "NOT_FOUND", message: `No route for ${request.method} ${request.url}` } });
        return;
      }
      const filePath = resolveStaticFile(root, request.url);
      if (filePath !== null) {
        const extension = extname(filePath).toLowerCase();
        void reply.header("content-type", MIME_BY_EXTENSION[extension] ?? "application/octet-stream").send(readFileSync(filePath));
        return;
      }
      // SPA fallback: client-side routing owns unknown paths.
      const indexFile = join(root, "index.html");
      if (existsSync(indexFile)) {
        void reply.header("content-type", MIME_BY_EXTENSION[".html"]!).send(readFileSync(indexFile));
        return;
      }
      void reply.status(404).send({ error: { code: "NOT_FOUND", message: `No route for ${request.method} ${request.url}` } });
    });
  } else {
    app.setNotFoundHandler((request, reply) => {
      void reply.status(404).send({
        error: { code: "NOT_FOUND", message: `No route for ${request.method} ${request.url}` },
      });
    });
  }

  return app;
}

/** Resolves a URL pathname to a file inside root; null when missing or outside root. */
function resolveStaticFile(root: string, url: string): string | null {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(url, "http://local").pathname);
  } catch {
    return null;
  }
  if (pathname === "/") pathname = "/index.html";
  const candidate = normalize(join(root, pathname));
  if (candidate !== root && !candidate.startsWith(root + sep) && !candidate.startsWith(root + "/")) {
    return null; // path traversal attempt
  }
  return existsSync(candidate) ? candidate : null;
}

/** Convenience: build default deps from raw config + repositories factory. */
export { buildSettingsView };
export type { ServerDeps };

/** Shared silent logger used when the app layer does not provide one. */
export function defaultLogger(): SentinelLogger {
  return createLogger({ name: "@sentinelqa/server", level: "info" });
}