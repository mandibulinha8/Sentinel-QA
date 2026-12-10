/**
 * Phase 5 acceptance script (docs/ROADMAP.md §Fase 5).
 *
 * Verifies the acceptance criteria with real executions and NO external
 * network / NO real LLM (the designer core is deterministic; the AI path is
 * exercised through the scripted SimulatedProvider, exactly as CI does):
 *
 *  1. From reference-app requirements (login validation + customer creation)
 *     a design job generates structured test cases: formal techniques applied
 *     (EP functional/negative, bug regression, discovered-flow scenario) and
 *     every case traceable to the ingested requirements.
 *  2. Redundancy is detected: two identical historical bugs produce a
 *     duplicate-case group; requirements without covering cases are reported.
 *  3. Designed cases are clearly pending: they never auto-approve, explicit
 *     approval works through the review API, and content changes reset the
 *     approval to pending (deterministic re-runs preserve it).
 *  4. SimulatedProvider reproduces the design in CI: with a scripted provider
 *     the job reports modelSource=ai, invented requirement references are
 *     filtered, AI metrics are recorded, two identical runs produce identical
 *     cases, and a failing provider degrades to the manual model.
 *
 * Prerequisites: pnpm build.
 * Run: pnpm acceptance:phase5   (or: npx tsx scripts/acceptance-phase5.ts)
 */

import type { AiChatResult, AiService } from "../packages/ai/src/index.js";
import { SimulatedProvider } from "../packages/ai/src/index.js";
import { parseConfig, type SentinelConfig } from "../packages/config/src/index.js";
import {
  closeDatabase,
  createAiCallsRepository,
  createDesignRepository,
  createJobsRepository,
  createProjectsRepository,
  migrate,
  openDatabase,
} from "../packages/db/src/index.js";
import { JobManager } from "../packages/runtime/src/index.js";
import { createApp, registerDesignHandler } from "../packages/server/src/index.js";

const sleep = (ms: number): Promise<void> => new Promise((res) => setTimeout(res, ms));

let failures = 0;
function check(label: string, condition: boolean, detail = ""): void {
  const mark = condition ? "✅" : "❌";
  console.log(`  ${mark} ${label}${detail !== "" ? ` — ${detail}` : ""}`);
  if (!condition) failures += 1;
}

// ---------------------------------------------------------------------------
// Reference-app design material (apps/reference-app: login + customers).
// ---------------------------------------------------------------------------

const REQUIREMENTS = [
  {
    id: "REQ-LOGIN",
    title: "Login",
    description: "Users sign in with email and password; invalid credentials are rejected with a validation error.",
    source: "acceptance_criteria" as const,
  },
  {
    id: "REQ-CUSTOMERS",
    title: "Customer management",
    description: "Authenticated users can view the customer list and create customers with name, email and company.",
    source: "story" as const,
  },
  {
    id: "REQ-PROFILE",
    title: "Profile",
    description: "Users can update their profile from the dashboard.",
    source: "story" as const,
  },
];

const PARAMETERS = [
  {
    id: "login.email",
    name: "Email",
    kind: "email" as const,
    requirementIds: ["REQ-LOGIN"],
    partitions: [
      { id: "valid", label: "Valid email", exampleValues: ["admin@reference.local"], valid: true },
      { id: "invalid", label: "Not an email", exampleValues: ["banana"], valid: false },
    ],
    rules: [],
    risk: "high" as const,
  },
  {
    id: "login.password",
    name: "Password",
    kind: "text" as const,
    requirementIds: ["REQ-LOGIN"],
    partitions: [
      { id: "strong", label: "Strong password", exampleValues: ["Admin#123"], valid: true },
      { id: "weak", label: "Weak password", exampleValues: ["123"], valid: false },
    ],
    rules: [],
    risk: "high" as const,
  },
  {
    id: "customer-form.name",
    name: "Customer name",
    kind: "text" as const,
    requirementIds: ["REQ-CUSTOMERS"],
    partitions: [
      { id: "full", label: "Full name", exampleValues: ["Ada Lovelace"], valid: true },
      { id: "digits", label: "Digits only", exampleValues: ["123"], valid: false },
    ],
    rules: [],
    risk: "medium" as const,
  },
];

/** Two IDENTICAL historical bugs → duplicate regression cases (redundancy). */
const BUGS = [
  { id: "BUG-9", title: "Session leak", description: "Sessions survived logout." },
  { id: "BUG-9", title: "Session leak", description: "Sessions survived logout." },
];

const FLOWS = [{ id: "FLOW-1", name: "Login flow", steps: ["Open login", "Submit credentials", "Expect dashboard"] }];

function designInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requirements: REQUIREMENTS,
    parameters: PARAMETERS,
    bugs: BUGS,
    discoveredFlows: FLOWS,
    ...overrides,
  };
}

/** The AI-extracted model the SimulatedProvider scripts (task design.extract-model). */
const EXTRACTED_MODEL = {
  parameters: [
    {
      id: "customer-form.company",
      name: "Customer company",
      kind: "text",
      // INVENTED-REQ does not exist in the input: extraction must filter it.
      requirementIds: ["REQ-CUSTOMERS", "INVENTED-REQ"],
      partitions: [
        { id: "present", label: "Company provided", exampleValues: ["Lovelace & Co"], valid: true },
        { id: "missing", label: "Company missing", exampleValues: ["(empty)"], valid: false },
      ],
      rules: [],
      risk: "medium",
    },
  ],
  rules: [],
  risks: [],
  decisionTables: [],
  stateMachines: [],
};

/** Minimal AiService facade delegating chat to a swappable SimulatedProvider. */
function simulatedAiService(getProvider: () => SimulatedProvider): AiService {
  const chat = async <T>(request: Parameters<AiService["chat"]>[0]): Promise<AiChatResult<T>> =>
    getProvider().chat<T>(request as never) as Promise<AiChatResult<T>>;
  return {
    chat: chat as AiService["chat"],
    resolveModel: (() => {
      throw new Error("resolveModel is not used by the designer");
    }) as AiService["resolveModel"],
    providers: new Map(),
    listModels: () => [],
  };
}

// ---------------------------------------------------------------------------

interface Harness {
  app: ReturnType<typeof createApp>;
  manager: JobManager;
  baseUrl: string;
}

// Shared harness state (single in-memory database across both stacks).
let harnessDb: ReturnType<typeof openDatabase>;
let harnessConfig: SentinelConfig;
let harnessProjects: ReturnType<typeof createProjectsRepository>;
let harnessAiCalls: ReturnType<typeof createAiCallsRepository>;
let harnessDesign: ReturnType<typeof createDesignRepository>;

async function startHarness(deps: { aiService?: AiService }): Promise<Harness> {
  const manager = new JobManager({ jobs: createJobsRepository(harnessDb), checkpointPollMs: 10, stopTimeoutMs: 2000 });
  registerDesignHandler(manager, { db: harnessDb, ...(deps.aiService !== undefined ? { aiService: deps.aiService } : {}) });
  const app = createApp({
    config: harnessConfig,
    projects: harnessProjects,
    jobs: createJobsRepository(harnessDb),
    aiCalls: harnessAiCalls,
    jobManager: manager,
    design: harnessDesign,
  });
  await manager.start();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (typeof address !== "object" || address === null) throw new Error("no address");
  return { app, manager, baseUrl: `http://127.0.0.1:${address.port}` };
}

async function main(): Promise<void> {
  console.log("[1/8] Setting up the deterministic design stack (no AI)…");
  const parsed = parseConfig({ dataDir: "./data" });
  if (!parsed.success) throw new Error("config failed");
  harnessConfig = parsed.config;
  harnessDb = openDatabase(":memory:");
  migrate(harnessDb);
  harnessProjects = createProjectsRepository(harnessDb);
  harnessAiCalls = createAiCallsRepository(harnessDb);
  harnessDesign = createDesignRepository(harnessDb);

  const deterministic = await startHarness({});
  const project = harnessProjects.create({ name: "Acceptance Designer", description: "phase 5 acceptance" });

  async function api(baseUrl: string, method: string, path: string, payload?: unknown): Promise<Response> {
    return fetch(`${baseUrl}${path}`, {
      method,
      ...(payload !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
  }

  async function submitDesign(baseUrl: string, input: Record<string, unknown>, projectId = project.id): Promise<string> {
    const submit = await api(baseUrl, "POST", "/api/jobs", {
      kind: "design",
      projectId,
      params: { input, techniques: ["equivalence_partitioning", "boundary_value_analysis"] },
    });
    if (submit.status !== 201) throw new Error(`job submit failed: ${submit.status} ${await submit.text()}`);
    const job = (await submit.json()) as { id: string };
    return job.id;
  }

  async function awaitFinished(baseUrl: string, jobId: string): Promise<Record<string, unknown>> {
    let record: Record<string, unknown> = {};
    for (let attempt = 0; attempt < 400; attempt++) {
      record = (await (await api(baseUrl, "GET", `/api/jobs/${jobId}`)).json()) as Record<string, unknown>;
      if (["finished", "failed", "cancelled"].includes(record["status"] as string)) break;
      await sleep(50);
    }
    return record;
  }

  /** The designer report of a finished job (phase=finished progress event). */
  async function designReport(baseUrl: string, jobId: string): Promise<Record<string, unknown> | undefined> {
    const events = (await (await api(baseUrl, "GET", `/api/jobs/${jobId}/events`)).json()) as {
      items: Array<{ payload: unknown }>;
    };
    for (const event of events.items) {
      const progress = (event.payload as { progress?: { design?: Record<string, unknown> } }).progress;
      if (progress?.design?.["phase"] === "finished") return progress.design;
    }
    return undefined;
  }

  interface CaseRow {
    id: string;
    title: string;
    status: string;
    testCase: {
      technique?: string;
      testType?: string;
      requirementIds?: string[];
      oracleMode?: string;
      expectedResults?: Array<{ provenance?: { source?: string } }>;
    };
  }

  async function listCases(baseUrl: string): Promise<CaseRow[]> {
    const response = await api(baseUrl, "GET", `/api/projects/${project.id}/test-cases`);
    const body = (await response.json()) as { items: CaseRow[] };
    return body.items;
  }

  let succeeded = false;
  let aiStack: Harness | undefined;
  try {
    // -- Criterion 1: deterministic design from reference-app requirements ---
    console.log("[2/8] Running a deterministic design job (manual model, no AI)…");
    const job1 = await submitDesign(deterministic.baseUrl, designInput());
    const finished1 = await awaitFinished(deterministic.baseUrl, job1);
    check("design job finished", finished1["status"] === "finished", String(finished1["status"]));
    if (finished1["status"] !== "finished") throw new Error(`job ended as ${finished1["status"]}`);

    const report1 = await designReport(deterministic.baseUrl, job1);
    check("design report emitted (modelSource=manual)", report1?.["modelSource"] === "manual", String(report1?.["modelSource"]));

    const cases1 = await listCases(deterministic.baseUrl);
    // 3 parameters × 2 partitions (EP) + 2 bug regressions + 1 flow scenario = 9.
    check("9 structured cases generated (EP + regression + scenario)", cases1.length === 9, `${cases1.length} cases`);
    const techniques = new Set(cases1.map((row) => row.testCase.technique));
    check(
      "formal techniques applied (EP, regression, model-based scenario)",
      techniques.has("equivalence_partitioning") && techniques.has("negative_testing") && techniques.has("model_based"),
      [...techniques].join(", "),
    );
    const testTypes = new Set(cases1.map((row) => row.testCase.testType));
    check("functional AND negative cases emerge from the techniques", testTypes.has("functional") && testTypes.has("negative"), [...testTypes].join(", "));

    // Traceability: every technique-generated case references an ingested requirement.
    const traced = cases1.filter((row) => (row.testCase.requirementIds?.length ?? 0) > 0);
    check("cases are traceable to requirements", traced.length >= 8, `${traced.length}/${cases1.length} cases carry requirement ids`);
    const requirementIds = new Set(cases1.flatMap((row) => row.testCase.requirementIds ?? []));
    check(
      "cases reference the reference-app requirements (REQ-LOGIN, REQ-CUSTOMERS)",
      requirementIds.has("REQ-LOGIN") && requirementIds.has("REQ-CUSTOMERS"),
      [...requirementIds].join(", "),
    );
    const scenario = cases1.find((row) => row.title.startsWith("Flow:"));
    check(
      "discovered-flow scenario carries observed provenance + characterization oracle",
      scenario !== undefined &&
        scenario.testCase.expectedResults?.[0]?.provenance?.source === "observed" &&
        scenario.testCase.oracleMode === "characterization",
    );

    // -- Criterion 2: redundancy + coverage analysis --------------------------
    console.log("[3/8] Verifying redundancy detection and coverage analysis…");
    const analysis = report1?.["analysis"] as { duplicates?: string[][]; uncoveredRequirements?: string[] } | undefined;
    check("duplicate cases detected (two identical bugs)", analysis?.duplicates?.length === 1, JSON.stringify(analysis?.duplicates));
    check(
      "uncovered requirement reported (REQ-PROFILE has no parameter)",
      analysis?.uncoveredRequirements?.includes("REQ-PROFILE") ?? false,
      JSON.stringify(analysis?.uncoveredRequirements),
    );

    // -- Criterion 3: pending ≠ approved --------------------------------------
    console.log("[4/8] Verifying the approval lifecycle (pending is the default)…");
    check("all designed cases start pending", cases1.every((row) => row.status === "pending"));
    const tc001 = cases1.find((row) => row.id === "TC-001");
    check("TC-001 exists", tc001 !== undefined, tc001?.title ?? "");

    const approve = await api(deterministic.baseUrl, "PATCH", `/api/projects/${project.id}/test-cases/TC-001`, { status: "approved" });
    const approvedBody = (await approve.json()) as { status: string };
    check("explicit approval through the review API", approvedBody.status === "approved");

    // Deterministic re-run with identical input → identical content → approval preserved.
    const job2 = await submitDesign(deterministic.baseUrl, designInput());
    const finished2 = await awaitFinished(deterministic.baseUrl, job2);
    check("deterministic re-run finished", finished2["status"] === "finished", String(finished2["status"]));
    const cases2 = await listCases(deterministic.baseUrl);
    const tc001Again = cases2.find((row) => row.id === "TC-001");
    check("identical re-run keeps the approved status (reproducible design)", tc001Again?.status === "approved", tc001Again?.status ?? "");
    check("re-run still generates the same 9 cases", cases2.length === 9, `${cases2.length} cases`);

    // Content change (different example value) → approval resets to pending.
    const changedInput = designInput({
      parameters: PARAMETERS.map((parameter) =>
        parameter.id === "login.email"
          ? {
              ...parameter,
              partitions: [
                parameter.partitions[0]!,
                { ...parameter.partitions[1]!, exampleValues: ["no-at-sign.example"] },
              ],
            }
          : parameter,
      ),
    });
    const job3 = await submitDesign(deterministic.baseUrl, changedInput);
    const finished3 = await awaitFinished(deterministic.baseUrl, job3);
    check("re-design with changed content finished", finished3["status"] === "finished", String(finished3["status"]));
    const cases3 = await listCases(deterministic.baseUrl);
    const tc001Changed = cases3.find((row) => row.id === "TC-001");
    check(
      "changed case content resets the approval to pending",
      tc001Changed?.status === "pending",
      tc001Changed?.status ?? "",
    );

    // Requirement approval also works through the API.
    const reqApprove = await api(deterministic.baseUrl, "PATCH", `/api/projects/${project.id}/requirements/REQ-LOGIN`, {
      status: "approved",
    });
    const reqBody = (await reqApprove.json()) as { status: string };
    check("requirements can be approved through the review API", reqBody.status === "approved");

    // -- Criterion 4: SimulatedProvider reproduces the design in CI -----------
    console.log("[5/8] Running the AI path through the scripted SimulatedProvider (CI mode)…");
    let simulated = new SimulatedProvider(
      [
        {
          match: { task: "design.extract-model" },
          repeat: true,
          response: { content: JSON.stringify(EXTRACTED_MODEL), usage: { promptTokens: 120, completionTokens: 80 } },
        },
      ],
      { onCall: (metrics) => harnessAiCalls.record(metrics) },
    );
    aiStack = await startHarness({ aiService: simulatedAiService(() => simulated) });

    const aiProject = harnessProjects.create({ name: "Acceptance Designer (AI)", description: "phase 5 acceptance AI path" });
    const jobAi1 = await submitDesign(aiStack.baseUrl, designInput(), aiProject.id);
    const finishedAi1 = await awaitFinished(aiStack.baseUrl, jobAi1);
    check("AI design job finished", finishedAi1["status"] === "finished", String(finishedAi1["status"]));
    const reportAi1 = await designReport(aiStack.baseUrl, jobAi1);
    check("design report emitted (modelSource=ai)", reportAi1?.["modelSource"] === "ai", String(reportAi1?.["modelSource"]));

    const aiCasesResponse = await api(aiStack.baseUrl, "GET", `/api/projects/${aiProject.id}/test-cases`);
    const aiCases = ((await aiCasesResponse.json()) as { items: CaseRow[] }).items;
    // 9 manual cases + 2 extracted-company cases = 11.
    check("AI extraction enriched the model (11 cases)", aiCases.length === 11, `${aiCases.length} cases`);
    const companyCases = aiCases.filter((row) => row.title.includes("Customer company"));
    check("extracted parameter produced cases", companyCases.length === 2, `${companyCases.length} company cases`);
    const referencedIds = new Set(aiCases.flatMap((row) => row.testCase.requirementIds ?? []));
    check("invented requirement reference filtered (INVENTED-REQ absent)", !referencedIds.has("INVENTED-REQ"), [...referencedIds].join(", "));
    check("extracted case still traces to a real requirement", companyCases.every((row) => row.testCase.requirementIds?.includes("REQ-CUSTOMERS")));

    // AI activity metrics recorded (AI Activity UI source).
    const aiCallRows = harnessAiCalls.list();
    const extractCalls = aiCallRows.filter((call) => call.task === "design.extract-model");
    check(
      "AI calls recorded with usage metrics",
      extractCalls.length >= 1 && extractCalls.every((call) => call.status === "ok" && call.promptTokens === 120),
      `${extractCalls.length} calls`,
    );

    console.log("[6/8] Reproducibility: a second identical run produces identical cases…");
    const jobAi2 = await submitDesign(aiStack.baseUrl, designInput(), aiProject.id);
    const finishedAi2 = await awaitFinished(aiStack.baseUrl, jobAi2);
    check("second AI run finished", finishedAi2["status"] === "finished", String(finishedAi2["status"]));
    const aiCasesResponse2 = await api(aiStack.baseUrl, "GET", `/api/projects/${aiProject.id}/test-cases`);
    const aiCases2 = ((await aiCasesResponse2.json()) as { items: CaseRow[] }).items;
    const fingerprint = (rows: CaseRow[]): string =>
      rows.map((row) => `${row.id}|${row.title}|${row.testCase.technique}|${(row.testCase.requirementIds ?? []).join(",")}`).join("\n");
    check("two scripted runs produce identical case structures", fingerprint(aiCases) === fingerprint(aiCases2));

    console.log("[7/8] Degradation: a failing provider falls back to the manual model…");
    simulated = new SimulatedProvider(
      [{ match: { task: "design.extract-model" }, repeat: true, response: { failWith: { message: "provider down (simulated)" } } }],
      { onCall: (metrics) => harnessAiCalls.record(metrics) },
    );
    // Fresh project so the degraded run's case count is isolated from the AI runs.
    const degradedProject = harnessProjects.create({ name: "Acceptance Designer (degraded)", description: "phase 5 degraded path" });
    const jobAi3 = await submitDesign(aiStack.baseUrl, designInput(), degradedProject.id);
    const finishedAi3 = await awaitFinished(aiStack.baseUrl, jobAi3);
    check("degraded design job finished", finishedAi3["status"] === "finished", String(finishedAi3["status"]));
    const reportAi3 = await designReport(aiStack.baseUrl, jobAi3);
    check("design report emitted (modelSource=degraded)", reportAi3?.["modelSource"] === "degraded", String(reportAi3?.["modelSource"]));
    const degradedCasesResponse = await api(aiStack.baseUrl, "GET", `/api/projects/${degradedProject.id}/test-cases`);
    const degradedCases = ((await degradedCasesResponse.json()) as { items: CaseRow[] }).items;
    check("manual cases still generated without a working AI", degradedCases.length === 9, `${degradedCases.length} cases`);
    const failedCalls = harnessAiCalls.list().filter((call) => call.task === "design.extract-model" && call.status === "error");
    check("failed AI call recorded in AI activity", failedCalls.length >= 1, `${failedCalls.length} error calls`);

    succeeded = true;
    console.log("\nPHASE 5 ACCEPTANCE: PASS ✅");
    console.log("  - Reference-app requirements → traceable structured cases with formal techniques applied.");
    console.log("  - Redundancy detected; pending approval is the default and resets on content change.");
    console.log("  - SimulatedProvider reproduces the design in CI (ai / identical runs / degraded).");
  } finally {
    await deterministic.app.close().catch(() => undefined);
    await deterministic.manager.stop().catch(() => undefined);
    if (typeof aiStack !== "undefined") {
      await aiStack.app.close().catch(() => undefined);
      await aiStack.manager.stop().catch(() => undefined);
    }
    closeDatabase(harnessDb);
  }

  if (!succeeded || failures > 0) {
    console.error(`\nPHASE 5 ACCEPTANCE: FAIL ❌ (${failures} failed check(s))`);
    process.exitCode = 1;
  }
  // Explicit exit: keep-alive sockets must not outlive the checks.
  process.exit(process.exitCode ?? 0);
}

main().catch((error: unknown) => {
  console.error("\nPHASE 5 ACCEPTANCE: FAIL");
  console.error(error);
  process.exitCode = 1;
  process.exit(1);
});
