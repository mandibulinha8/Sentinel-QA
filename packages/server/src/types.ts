import type { SentinelConfig } from "@sentinelqa/config";
import type { AiCallsRepository, ElementsRepository, JobsRepository, ProjectsRepository, TestsRepository } from "@sentinelqa/db";
import type { KbRepository } from "@sentinelqa/kb";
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
  /** Knowledge graph access (phase 3+); routes degrade to 501 when absent. */
  kb?: KbRepository;
  /** Test IR + reusable flow persistence (phase 4+); routes degrade to 501. */
  tests?: TestsRepository;
  /** Element registry access for review (phase 4+); routes degrade to 501. */
  elements?: ElementsRepository;
  logger?: SentinelLogger;
}

export interface ListResponse<T> {
  items: T[];
}