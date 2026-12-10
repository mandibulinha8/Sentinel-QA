import type { SentinelConfig } from "@sentinelqa/config";
import type {
  AiCallsRepository,
  CredentialsRepository,
  DesignRepository,
  ElementsRepository,
  JobsRepository,
  MaintenanceRepository,
  ProjectsRepository,
  TestRunsRepository,
  TestsRepository,
} from "@sentinelqa/db";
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
  /** Requirements + test cases persistence (phase 5+); routes degrade to 501. */
  design?: DesignRepository;
  /** Repair proposal persistence + lifecycle (phase 9+); routes degrade to 501. */
  maintenance?: MaintenanceRepository;
  /** Test execution persistence (runs + results); dashboard degrades when absent. */
  testRuns?: TestRunsRepository;
  /** Testing credentials (secrets encrypted at rest); routes + authenticated exploration degrade when absent. */
  credentials?: CredentialsRepository;
  logger?: SentinelLogger;
}

export interface ListResponse<T> {
  items: T[];
}