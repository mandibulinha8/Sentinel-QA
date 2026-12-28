# Changelog

All notable changes to this project, derived from the delivery history
(see [docs/ROADMAP.md](docs/ROADMAP.md) for phase criteria and acceptance evidence).

## v0.1.0 — phases 0–10

### Phase 10 — Product integration

- Dashboard aggregating real data: projects, tests by status, recent executions
  with measured durations, failures, flaky tests, pending maintenance proposals,
  requirement coverage and AI activity.
- Test export: every test bundled as native Playwright source + Test IR + element
  registry + reusable flows, runnable with `npx playwright test`.
- Measured performance benchmark: the same suite compiled as IR vs. a
  hand-written Playwright suite, same engine, same app (compiled output is native
  Playwright — no runtime overhead).
- User guide ([docs/USER_GUIDE.md](docs/USER_GUIDE.md)) covering the full
  end-to-end workflow.
- Authenticated exploration: encrypted testing credentials (AES-256-GCM),
  deterministic login on the initial state, exploration continues post-login;
  secrets never persisted, emitted or logged.
- Exhaustive exploration: same-URL recovery with real reload, DOM quiescence
  before capture (stable fingerprints for async content), hash-routing fragment
  links as activatable actions.

### Phase 9 — Intelligent maintenance

- Failure diagnosis with evidence and confidence (locator changed, functional
  regression, environment, auth, data, timing, flaky, requirement changed,
  unknown).
- Reviewable self-healing proposals with a full lifecycle
  (proposed → approved/rejected → applied → reverted); assertions and expected
  results are never touched; functional failures are never "repaired".

### Phase 8 — Test Quality Engine

- Pure static analysis (weak assertions, sleeps, duplicates, redundant steps,
  locator validation), repeated execution with flakiness and isolation verdicts,
  observed-vs-estimated coverage kept separate, controlled mutation testing with
  guaranteed source restoration.

### Phase 7 — Visual grounding

- Configurable screenshot→coordinates adapters (generic normalizer, Liquid
  Fusion preset, deterministic CI simulator), coordinate reconciliation
  (DPR/viewport/scroll/iframes), `elementFromPoint` DOM reconciliation,
  DOM-first dependency verdict and visual-dependent test marking.

### Phase 6 — AI Test Builder

- Approved cases → knowledge retrieval → interpretation → Test IR → compile →
  execute, with deterministic failure classification and bounded correction
  (timeouts only, assertions immutable). Code preview endpoint + Builder UI.

### Phase 5 — AI Test Designer

- Structured test cases with provenance and approval lifecycle; deterministic
  formal techniques (EP, BVA, decision tables, state transition, pairwise,
  bug regression, flow scenarios); defensive AI extraction that only enriches;
  redundancy and coverage analysis.

### Phase 4 — Intelligent recorder

- In-page recording hooks, semantic identification, coalescing sessions,
  deterministic conversion to Test IR with observed oracle, reusable flow
  detection, element registration with evidence, review UI.

### Phase 3 — Knowledge and exploration

- Application Knowledge Graph (nodes/edges with mandatory provenance, layered
  state fingerprints, deduplication, staleness detection, selective task-oriented
  context retrieval). Hybrid explorer: bounded DFS frontier, safety policies,
  strict locators, budgets, cooperative stop, churn detection. Optional AI
  prioritization/purpose inference degrading to deterministic order. Explorer +
  Knowledge Graph UI (React Flow).

### Phase 2 — AI infrastructure

- OpenAI-compatible provider abstraction (structured-output cascade, retries with
  backoff, concurrency semaphore, per-call metrics, tool allowlist with
  injection defense), deterministic simulated provider for CI, persistent job
  manager (pause/resume/cancel, budgets, heartbeats, orphan recovery), Fastify
  API with SSE and JSONL traces, initial web UI.

### Phase 1 — Deterministic automation core

- Test IR schemas (Zod), element registry with configurable resolution policy,
  Playwright browser engine, deterministic IR→Playwright compiler with
  incremental compilation, test runner ingesting real Playwright reports,
  reference app.

### Phase 0 — Foundations

- pnpm monorepo (ESM), core contracts, structured logging with correlation ids
  and secret sanitization, Zod-validated configuration, `node:sqlite` database
  with numbered migrations and typed repositories, architecture docs + ADRs.
