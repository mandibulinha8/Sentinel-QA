export * from "./types.js";
export * from "./errors.js";
export * from "./settings-view.js";
export * from "./app.js";
export { registerProjectRoutes } from "./routes/projects.js";
export { registerJobRoutes } from "./routes/jobs.js";
export { registerAiActivityRoutes } from "./routes/ai-activity.js";
export { registerEventRoutes } from "./routes/events.js";
export { registerKnowledgeRoutes } from "./routes/knowledge.js";
export { registerRecordingRoutes } from "./routes/recording.js";
export { registerTestsRoutes } from "./routes/tests.js";
export { registerDesignRoutes } from "./routes/design.js";
export { registerMaintenanceRoutes } from "./routes/maintenance.js";
export { registerDashboardRoutes } from "./routes/dashboard.js";
export { buildDashboardView, type DashboardView } from "./dashboard-view.js";
export { registerExplorationHandler, explorationParamsSchema } from "./jobs/exploration.js";
export type { ExplorationJobDeps, ExplorationParams } from "./jobs/exploration.js";
export { registerDesignHandler, designParamsSchema } from "./jobs/design.js";
export type { DesignJobDeps, DesignParams } from "./jobs/design.js";
export { registerBuildHandler, buildParamsSchema } from "./jobs/build.js";
export type { BuildJobDeps, BuildParams } from "./jobs/build.js";
export { registerQualityHandler, qualityParamsSchema } from "./jobs/quality.js";
export type { QualityJobDeps, QualityParams } from "./jobs/quality.js";
export { registerMaintenanceHandler, maintenanceParamsSchema } from "./jobs/maintenance.js";
export type { MaintenanceJobDeps, MaintenanceParams } from "./jobs/maintenance.js";
export {
  registerRecordingHandler,
  recordingParamsSchema,
  recordingInteractionSchema,
  performRecordingInteraction,
  stopRecording,
  getActiveRecording,
} from "./jobs/recording.js";
export type { RecordingJobDeps, RecordingParams, RecordingInteraction, ActiveRecording } from "./jobs/recording.js";