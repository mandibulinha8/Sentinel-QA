import type { SentinelConfig } from "@sentinelqa/config";
import type { AiCallsRepository, JobsRepository, ProjectsRepository } from "@sentinelqa/db";
import type { JobManager } from "@sentinelqa/runtime";
import type { SentinelLogger } from "@sentinelqa/core";

/** Everything the HTTP layer needs; constructed by the app layer. */
export interface ServerDeps {
  config: SentinelConfig;
  projects: ProjectsRepository;
  jobs: JobsRepository;
  aiCalls: AiCallsRepository;
  /** Required for job submission/control and the SSE stream. */
  jobManager: JobManager | undefined;
  logger: SentinelLogger;
}

export interface ListResponse<T> {
  items: T[];
}