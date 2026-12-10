/**
 * Typed API client for the SentinelQA server. Every component consumes real
 * backend data through these helpers — no mocks (ADR-0012).
 */

export interface Project {
  id: string;
  name: string;
  description: string | null;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

/** Testing credential (the secret is encrypted at rest and never returned). */
export interface CredentialRecord {
  id: string;
  projectId: string;
  environmentId: string | null;
  name: string;
  username: string | null;
  role: string | null;
  createdAt: string;
  updatedAt: string;
}

export type JobStatus = "queued" | "running" | "paused" | "cancelling" | "cancelled" | "finished" | "failed";

export interface JobRecord {
  id: string;
  kind: string;
  status: JobStatus;
  projectId: string | null;
  correlationId: string | null;
  params: unknown;
  progress: unknown;
  budget: unknown;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface JobEvent {
  id: string;
  jobId: string;
  seq: number;
  type: string;
  payload: unknown;
  at: string;
}

export interface AiCall {
  id: string;
  correlationId: string | null;
  jobId: string | null;
  task: string;
  role: string | null;
  providerId: string;
  modelId: string;
  mode: string;
  status: "ok" | "error" | "cancelled" | "rejected";
  attempts: number;
  promptTokens: number | null;
  completionTokens: number | null;
  latencyMs: number | null;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  metadata: unknown;
}

export interface AiSummary {
  totalCalls: number;
  okCalls: number;
  errorCalls: number;
  cancelledCalls: number;
  rejectedCalls: number;
  promptTokens: number;
  completionTokens: number;
  averageLatencyMs: number | null;
  byTask: Array<{ task: string; calls: number }>;
  byModel: Array<{ providerId: string; modelId: string; calls: number }>;
}

export interface SettingsView {
  dataDir: string;
  log: { level: string };
  server: { host: string; port: number };
  browser: Record<string, unknown>;
  locatorPolicy: Record<string, unknown>;
  budgets: Record<string, number>;
  ai: {
    providers: Array<{
      id: string;
      name: string;
      kind: string;
      baseUrl: string;
      apiKeyEnv: string | null;
      apiKeyPresent: boolean;
      timeoutMs: number;
      maxRetries: number;
      concurrency: number;
    }>;
    models: Array<{
      id: string;
      modelId: string;
      providerId: string;
      roles: string[];
      contextWindow?: number;
      maxOutputTokens?: number;
      temperature?: number;
      capabilities: { structuredOutput: string; vision: boolean; toolCalling: boolean };
    }>;
    defaultRoles: Record<string, string | undefined>;
  };
  security: { masterKeyEnv: string };
}

export interface ApiError {
  code: string;
  message: string;
  details?: unknown;
}

export type KbNodeKind =
  | "application" | "module" | "page" | "state" | "component" | "element" | "form" | "action"
  | "endpoint" | "role" | "precondition" | "rule" | "requirement" | "test_case" | "test"
  | "bug" | "evidence" | "change";

export interface KbNode {
  id: string;
  kind: KbNodeKind;
  projectId: string | null;
  parentId: string | null;
  name: string | null;
  urlPattern: string | null;
  fingerprint: string | null;
  metadata: Record<string, unknown> | null;
  provenance: string;
  verifiedAt: string | null;
  stale: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface KbEdge {
  id: string;
  projectId: string;
  fromId: string;
  toId: string;
  kind: string;
  metadata: Record<string, unknown> | null;
  provenance: string;
  createdAt: string;
}

export interface KbGraph {
  items: KbNode[];
  edges: KbEdge[];
}

export interface KbSummary {
  totalNodes: number;
  staleNodes: number;
  byKind: Array<{ kind: string; count: number }>;
}

// -- Recording (phase 4) -----------------------------------------------------

export type RecordedActionKind = "navigate" | "click" | "fill" | "select" | "check" | "submit";

export interface RecordedAction {
  kind: RecordedActionKind;
  at: string;
  url?: string;
  value?: string;
  checked?: boolean;
  target?: { logicalId: string; key: string };
}

export interface RecordingState {
  jobId: string;
  recordingId: string;
  startUrl: string;
  currentUrl: string;
  actionCount: number;
  actions: RecordedAction[];
  stopRequested: boolean;
}

export type TestStatus = "draft" | "approved" | "archived";

export interface TestRecord {
  projectId: string;
  id: string;
  suite: string;
  name: string;
  ir: {
    schemaVersion: string;
    id: string;
    name: string;
    suite: string;
    oracleMode: string;
    tags: string[];
    steps: Array<Record<string, unknown>>;
    metadata: { generatedBy?: string; recordingId?: string; correlationId?: string };
    [key: string]: unknown;
  };
  status: TestStatus;
  recordingId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FlowRecord {
  projectId: string;
  id: string;
  name: string;
  ir: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ExportedTest {
  id: string;
  suite: string;
  name: string;
  status: TestStatus;
  ir: Record<string, unknown>;
  source: string | null;
  codegenError: string | null;
}

export interface TestExportBundle {
  project: { id: string; name: string };
  readme: string;
  tests: ExportedTest[];
  elements: ElementSummary[];
  flows: FlowRecord[];
}

export interface ElementSummary {
  id: string;
  logicalId: string;
  description: string | null;
  role: string | null;
  accessibleName: string | null;
  status: string;
  candidates: Array<{ candidate: { strategy: string; value: unknown }; meta: { source?: string } }>;
}

// -- Intelligent Maintenance (phase 9) ----------------------------------------

export type ProposalStatus = "proposed" | "approved" | "rejected" | "applied" | "reverted";
export type RepairKind = "element_candidates" | "test_timing";

export interface RepairProposalRecord {
  id: string;
  projectId: string;
  testId: string;
  category: string;
  kind: RepairKind;
  elementLogicalId: string | null;
  confidence: number;
  status: ProposalStatus;
  diagnosis: unknown;
  original: unknown;
  candidate: unknown;
  changes: unknown;
  affectedTests: string[];
  validation: unknown;
  createdAt: string;
  updatedAt: string;
}

// -- Dashboard (phase 10) -------------------------------------------------------

export interface DashboardRunSummary {
  id: string;
  projectId: string | null;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  durationMs: number;
}

export interface DashboardFlakyTest {
  testId: string;
  title: string;
  results: number;
  passed: number;
  failed: number;
  flaky: number;
}

export interface DashboardView {
  projects: { total: number };
  tests: { total: number; byStatus: Record<string, number> };
  runs: {
    total: number;
    totals: { passed: number; failed: number; flaky: number; skipped: number };
    recent: DashboardRunSummary[];
  };
  flaky: DashboardFlakyTest[];
  maintenance: { proposed: number; approved: number; applied: number; reverted: number; rejected: number };
  coverage: { requirementsTotal: number; requirementsCovered: number };
  ai: { totalCalls: number; okCalls: number; errorCalls: number; promptTokens: number; completionTokens: number };
}

export interface AssertionInput {
  target: { element?: string } | { url?: true } | { title?: true };
  check: string;
  expected?: string | number | boolean;
  attributeName?: string;
  description?: string;
}

// -- AI Test Designer (phase 5) ----------------------------------------------

export type DesignStatus = "pending" | "approved" | "rejected";

export interface RequirementRecord {
  projectId: string;
  id: string;
  title: string;
  description: string;
  source: string;
  status: DesignStatus;
  createdAt: string;
  updatedAt: string;
}

export interface TestCaseRecord {
  projectId: string;
  id: string;
  title: string;
  testCase: Record<string, unknown>;
  status: DesignStatus;
  createdAt: string;
  updatedAt: string;
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly apiError: ApiError,
  ) {
    super(apiError.message);
    this.name = "ApiRequestError";
  }
}

async function http<T>(path: string, init?: RequestInit): Promise<T> {
  // Only set the JSON content type when there is a body: Fastify rejects an
  // empty body declared as application/json (bodyless POSTs like approve/
  // reject/revert/cancel must not carry the header).
  const headers: Record<string, string> = { ...((init?.headers ?? {}) as Record<string, string>) };
  if (init?.body !== undefined && headers["content-type"] === undefined) {
    headers["content-type"] = "application/json";
  }
  const response = await fetch(path, { ...init, headers });
  if (response.status === 204) return undefined as T;
  const body = (await response.json()) as T | { error: ApiError };
  if (!response.ok) {
    const error = (body as { error: ApiError }).error;
    throw new ApiRequestError(response.status, error ?? { code: "UNKNOWN", message: response.statusText });
  }
  return body as T;
}

export const api = {
  projects: {
    list: (): Promise<{ items: Project[] }> => http("/api/projects"),
    create: (input: { name: string; description?: string | null }): Promise<Project> =>
      http("/api/projects", { method: "POST", body: JSON.stringify(input) }),
    remove: (id: string): Promise<void> => http(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
  },
  credentials: {
    list: (projectId: string): Promise<{ items: CredentialRecord[] }> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/credentials`),
    create: (
      projectId: string,
      input: { name: string; secret: string; username?: string | null; role?: string | null },
    ): Promise<CredentialRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/credentials`, { method: "POST", body: JSON.stringify(input) }),
    remove: (projectId: string, credentialId: string): Promise<void> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/credentials/${encodeURIComponent(credentialId)}`, { method: "DELETE" }),
  },
  jobs: {
    list: (filter: { status?: string; kind?: string; limit?: number } = {}): Promise<{ items: JobRecord[] }> => {
      const query = new URLSearchParams();
      if (filter.status) query.set("status", filter.status);
      if (filter.kind) query.set("kind", filter.kind);
      if (filter.limit) query.set("limit", String(filter.limit));
      const suffix = query.toString();
      return http(`/api/jobs${suffix !== "" ? `?${suffix}` : ""}`);
    },
    get: (id: string): Promise<JobRecord> => http(`/api/jobs/${encodeURIComponent(id)}`),
    events: (id: string, limit = 200): Promise<{ items: JobEvent[] }> =>
      http(`/api/jobs/${encodeURIComponent(id)}/events?limit=${limit}`),
    submit: (input: { kind: string; projectId?: string | null; params?: unknown }): Promise<JobRecord> =>
      http("/api/jobs", { method: "POST", body: JSON.stringify(input) }),
    pause: (id: string): Promise<JobRecord> => http(`/api/jobs/${encodeURIComponent(id)}/pause`, { method: "POST" }),
    resume: (id: string): Promise<JobRecord> => http(`/api/jobs/${encodeURIComponent(id)}/resume`, { method: "POST" }),
    cancel: (id: string): Promise<JobRecord> => http(`/api/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }),
    traceUrl: (id: string): string => `/api/jobs/${encodeURIComponent(id)}/trace.jsonl`,
  },
  ai: {
    list: (filter: { limit?: number } = {}): Promise<{ items: AiCall[] }> => {
      const query = new URLSearchParams();
      if (filter.limit) query.set("limit", String(filter.limit));
      const suffix = query.toString();
      return http(`/api/ai-activity${suffix !== "" ? `?${suffix}` : ""}`);
    },
    summary: (): Promise<AiSummary> => http("/api/ai-activity/summary"),
  },
  settings: (): Promise<SettingsView> => http("/api/settings"),
  kb: {
    graph: (projectId: string, filter: { kind?: string; limit?: number; includeStale?: boolean } = {}): Promise<KbGraph> => {
      const query = new URLSearchParams();
      if (filter.kind) query.set("kind", filter.kind);
      if (filter.limit) query.set("limit", String(filter.limit));
      if (filter.includeStale) query.set("includeStale", "true");
      const suffix = query.toString();
      return http(`/api/projects/${encodeURIComponent(projectId)}/kb${suffix !== "" ? `?${suffix}` : ""}`);
    },
    node: (id: string): Promise<{ node: KbNode; edges: KbEdge[]; neighbors: KbNode[] }> =>
      http(`/api/kb/nodes/${encodeURIComponent(id)}`),
    summary: (projectId: string): Promise<KbSummary> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/kb/summary`),
  },
  recordings: {
    state: (jobId: string): Promise<RecordingState> => http(`/api/jobs/${encodeURIComponent(jobId)}/recording`),
    interact: (jobId: string, interaction: Record<string, unknown>): Promise<{ ok: boolean }> =>
      http(`/api/jobs/${encodeURIComponent(jobId)}/recording/interactions`, { method: "POST", body: JSON.stringify(interaction) }),
    stop: (jobId: string): Promise<{ ok: boolean; stopping: boolean }> =>
      http(`/api/jobs/${encodeURIComponent(jobId)}/recording/stop`, { method: "POST" }),
  },
  tests: {
    list: (projectId: string, filter: { status?: TestStatus } = {}): Promise<{ items: TestRecord[] }> => {
      const query = new URLSearchParams();
      if (filter.status) query.set("status", filter.status);
      const suffix = query.toString();
      return http(`/api/projects/${encodeURIComponent(projectId)}/tests${suffix !== "" ? `?${suffix}` : ""}`);
    },
    get: (projectId: string, testId: string): Promise<TestRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/tests/${encodeURIComponent(testId)}`),
    patch: (projectId: string, testId: string, patch: { name?: string; status?: TestStatus }): Promise<TestRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/tests/${encodeURIComponent(testId)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      }),
    addAssertion: (projectId: string, testId: string, assertion: AssertionInput): Promise<TestRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/tests/${encodeURIComponent(testId)}/assertions`, {
        method: "POST",
        body: JSON.stringify(assertion),
      }),
    /** Generated Playwright source preview (phase 6 Test Builder). */
    code: (projectId: string, testId: string): Promise<{ testId: string; source: string; elementRefs: string[] }> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/tests/${encodeURIComponent(testId)}/code`),
    /** Project export: tests as native Playwright source + IR + elements + flows (phase 10). */
    export: (projectId: string): Promise<TestExportBundle> => http(`/api/projects/${encodeURIComponent(projectId)}/export`),
    flows: (projectId: string): Promise<{ items: FlowRecord[] }> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/flows`),
    elements: (projectId: string): Promise<{ items: ElementSummary[] }> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/elements`),
  },
  design: {
    requirements: (projectId: string, filter: { status?: DesignStatus } = {}): Promise<{ items: RequirementRecord[] }> => {
      const query = new URLSearchParams();
      if (filter.status) query.set("status", filter.status);
      const suffix = query.toString();
      return http(`/api/projects/${encodeURIComponent(projectId)}/requirements${suffix !== "" ? `?${suffix}` : ""}`);
    },
    setRequirementStatus: (projectId: string, requirementId: string, status: DesignStatus): Promise<RequirementRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/requirements/${encodeURIComponent(requirementId)}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    testCases: (projectId: string, filter: { status?: DesignStatus } = {}): Promise<{ items: TestCaseRecord[] }> => {
      const query = new URLSearchParams();
      if (filter.status) query.set("status", filter.status);
      const suffix = query.toString();
      return http(`/api/projects/${encodeURIComponent(projectId)}/test-cases${suffix !== "" ? `?${suffix}` : ""}`);
    },
    testCase: (projectId: string, caseId: string): Promise<TestCaseRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/test-cases/${encodeURIComponent(caseId)}`),
    setTestCaseStatus: (projectId: string, caseId: string, status: DesignStatus): Promise<TestCaseRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/test-cases/${encodeURIComponent(caseId)}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
  },
  maintenance: {
    list: (
      projectId: string,
      filter: { status?: ProposalStatus; testId?: string } = {},
    ): Promise<{ items: RepairProposalRecord[] }> => {
      const query = new URLSearchParams();
      if (filter.status) query.set("status", filter.status);
      if (filter.testId) query.set("testId", filter.testId);
      const suffix = query.toString();
      return http(`/api/projects/${encodeURIComponent(projectId)}/maintenance/proposals${suffix !== "" ? `?${suffix}` : ""}`);
    },
    get: (projectId: string, proposalId: string): Promise<RepairProposalRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/maintenance/proposals/${encodeURIComponent(proposalId)}`),
    approve: (projectId: string, proposalId: string): Promise<RepairProposalRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/maintenance/proposals/${encodeURIComponent(proposalId)}/approve`, {
        method: "POST",
      }),
    reject: (projectId: string, proposalId: string): Promise<RepairProposalRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/maintenance/proposals/${encodeURIComponent(proposalId)}/reject`, {
        method: "POST",
      }),
    apply: (projectId: string, proposalId: string, validation?: unknown): Promise<RepairProposalRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/maintenance/proposals/${encodeURIComponent(proposalId)}/apply`, {
        method: "POST",
        ...(validation !== undefined ? { body: JSON.stringify({ validation }) } : {}),
      }),
    revert: (projectId: string, proposalId: string): Promise<RepairProposalRecord> =>
      http(`/api/projects/${encodeURIComponent(projectId)}/maintenance/proposals/${encodeURIComponent(proposalId)}/revert`, {
        method: "POST",
      }),
  },
  dashboard: {
    get: (projectId?: string): Promise<DashboardView> => {
      const query = new URLSearchParams();
      if (projectId) query.set("projectId", projectId);
      const suffix = query.toString();
      return http(`/api/dashboard${suffix !== "" ? `?${suffix}` : ""}`);
    },
  },
};