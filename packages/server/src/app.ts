import { createLogger, type SentinelLogger } from "@sentinelqa/core";
import Fastify, { type FastifyInstance } from "fastify";
import { errorHandler } from "./errors.js";
import { registerAiActivityRoutes } from "./routes/ai-activity.js";
import { registerEventRoutes } from "./routes/events.js";
import { registerJobRoutes } from "./routes/jobs.js";
import { registerProjectRoutes } from "./routes/projects.js";
import { buildSettingsView } from "./settings-view.js";
import type { ServerDeps } from "./types.js";

/**
 * SentinelQA API server (Fastify). The app layer owns the database, the job
 * manager and the AI service; this module only wires HTTP routes.
 *
 * Phase 2 surface: projects, settings, jobs (list/submit/control/events/
 * trace export), ai-activity and the SSE event stream.
 */
export function createApp(deps: ServerDeps): FastifyInstance {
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
  registerEventRoutes(app, deps);

  app.setNotFoundHandler((request, reply) => {
    void reply.status(404).send({
      error: { code: "NOT_FOUND", message: `No route for ${request.method} ${request.url}` },
    });
  });

  return app;
}

/** Convenience: build default deps from raw config + repositories factory. */
export { buildSettingsView };
export type { ServerDeps };

/** Shared silent logger used when the app layer does not provide one. */
export function defaultLogger(): SentinelLogger {
  return createLogger({ name: "@sentinelqa/server", level: "info" });
}