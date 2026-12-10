import type { FastifyInstance } from "fastify";
import { buildDashboardView } from "../dashboard-view.js";
import type { ServerDeps } from "../types.js";

/**
 * Dashboard routes (instructions §16, Phase 10): a single aggregated, real
 * view of the automation state (projects, tests, executions, failures,
 * flakiness, pending proposals, coverage, AI activity). Optionally scoped to
 * one project via `?projectId=`.
 */

export function registerDashboardRoutes(app: FastifyInstance, deps: ServerDeps): void {
  app.get("/api/dashboard", async (request) => {
    const raw = (request.query ?? {}) as Record<string, unknown>;
    const projectId = typeof raw["projectId"] === "string" && raw["projectId"] !== "" ? raw["projectId"] : undefined;
    return buildDashboardView(deps, projectId);
  });
}
