import type { FastifyInstance } from "fastify";
import { ServiceUnavailableError } from "../errors.js";
import type { ServerDeps } from "../types.js";

/**
 * Server-Sent Events stream of job events (ADR-0008/ADR-0009): the UI
 * subscribes here for live progress instead of polling.
 */
export function registerEventRoutes(app: FastifyInstance, deps: ServerDeps): void {
  app.get("/api/events", async (request, reply) => {
    const manager = deps.jobManager;
    if (manager === undefined) {
      throw new ServiceUnavailableError("Job manager is not configured on this server");
    }

    reply.hijack();
    const raw = reply.raw;
    raw.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    raw.write("event: connected\ndata: {}\n\n");

    const unsubscribe = manager.subscribe((event) => {
      if (!raw.writableEnded) {
        raw.write(`event: job-event\ndata: ${JSON.stringify(event)}\n\n`);
      }
    });

    const keepAlive = setInterval(() => {
      if (!raw.writableEnded) raw.write(": keep-alive\n\n");
    }, 15_000);
    keepAlive.unref?.();

    const cleanup = (): void => {
      clearInterval(keepAlive);
      unsubscribe();
    };
    request.raw.on("close", cleanup);
    raw.on("close", cleanup);
  });
}