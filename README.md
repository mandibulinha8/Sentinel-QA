# Sentinel QA

AI-powered QA automation platform with **deterministic execution**: Playwright is the
automation engine, and an intelligent layer (discovery, test design, generation,
diagnosis, maintenance) never interferes with test runs. Tests live in a validated
intermediate representation (Test IR), compile to idiomatic native Playwright, and
export to run anywhere with `npx playwright test`.

> Status: **Phase 10 — product integration** complete (dashboard, Playwright export,
> measured performance benchmark, user guide). Phases 0–9 complete.
> See [docs/ROADMAP.md](docs/ROADMAP.md) for the full plan and
> [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

## Highlights

- **Deterministic core** — normal test execution never calls the AI. AI is used only
  to discover, reason, design, generate, diagnose and maintain.
- **Test IR + compiler** — structured, Zod-validated intermediate representation
  compiled to readable, typed Playwright Test source; incremental compilation keyed
  by element changes.
- **Hybrid AI explorer** — bounded DFS over UI states with semantic fingerprints,
  safety policies, budgets and optional authenticated exploration; persists an
  Application Knowledge Graph (React Flow UI included).
- **AI Test Designer** — formal techniques (EP, BVA, decision tables, state
  transition, pairwise) plus AI extraction, redundancy analysis and an approval
  lifecycle before automation.
- **AI Test Builder** — approved cases → IR → compile → real execution, with failure
  classification and bounded correction (assertions are immutable).
- **Intelligent maintenance** — failure diagnosis with evidence and confidence,
  reviewable/approvable/revertible self-healing proposals; the original failure is
  never hidden.
- **Test Quality Engine** — static analysis, flakiness/isolation across repeated
  runs, requirement coverage kept separate from estimates, and controlled mutation
  testing.
- **Visual grounding** — configurable screenshot-to-coordinates adapters (DOM-first
  reconciliation, Liquid Fusion preset) for canvas-like surfaces.
- **Persistent knowledge** — SQLite-backed knowledge graph with selective,
  task-oriented context retrieval instead of shipping the whole graph to the model.

## Requirements

- Node.js >= 22.5 (uses the native `node:sqlite`)
- pnpm >= 9

## Quick start

```bash
pnpm install
pnpm build                    # compiles every package (tsc -b, topological order)
pnpm test                     # unit/integration suite (Vitest; e2e gated by SENTINELQA_E2E)
pnpm dev                      # API server (127.0.0.1:8080) + web UI (localhost:5273)
```

Without a config file everything runs with defaults. To enable AI reasoning, copy
[sentinelqa.config.example.json](sentinelqa.config.example.json) to
`sentinelqa.config.json` and point it at any OpenAI-compatible endpoint (local or
cloud). The platform is fully usable without AI — deterministic jobs and the
simulated provider keep contracts and orchestration testable.

Environment overrides: `SENTINELQA_CONFIG`, `SENTINELQA_DATA_DIR`,
`SENTINELQA_SERVER_PORT`, `SENTINELQA_SERVER_HOST`, `SENTINELQA_LOG_LEVEL`,
`SENTINELQA_HEADLESS`, `SENTINELQA_MASTER_KEY`.

## Architecture

```
packages/   framework code (@sentinelqa/*): core, config, db, ai, browser, ir,
            elements, compiler, runner, explorer, kb, designer, recorder, builder,
            quality, visual, maintenance, runtime, server
apps/       reference-app (deterministic benchmark app), web (product UI)
scripts/    dev entry + per-phase acceptance scripts + performance benchmark
docs/       ARCHITECTURE · ROADMAP · USER_GUIDE · analysis · adr/
```

Package responsibilities, contracts, data model and flows are documented in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); formal decisions in
[docs/adr/](docs/adr/).

### Extension surfaces

- **AI providers** — any OpenAI-compatible endpoint via config (`packages/ai`);
  per-model roles, capabilities and budgets.
- **Visual grounding adapters** — plug a new screenshot model behind the normalizer
  interface (`packages/visual`).
- **Locator policy** — configurable strategy order (testid > role > label > id >
  attribute > css > ai), ambiguity policy and fragile-selector rejection
  (`packages/elements`, config `locatorPolicy`).
- **Job handlers** — exploration, recording, design, build, quality and maintenance
  jobs are registered independently (`packages/server/src/jobs/`).
- **Test IR extensions** — schemas plus TypeScript escape hatches for scenarios the
  IR cannot express (`packages/ir`).

## Development & verification

```bash
pnpm typecheck                # tsc -b across the monorepo
pnpm test                     # full Vitest suite
SENTINELQA_E2E=1 pnpm vitest run packages/browser packages/explorer packages/server packages/recorder packages/visual apps/web   # real-Chromium e2e
```

Each build phase has an acceptance script that runs real flows end to end
(`pnpm acceptance:phase1` … `acceptance:phase9`), plus:

```bash
pnpm benchmark:performance    # compiled suite vs. hand-written Playwright suite
pnpm generate:demo            # compile the acceptance IR into generated/demo-project/
```

## Reference app

[apps/reference-app](apps/reference-app) is the deterministic development/CI
benchmark (login, SPA navigation, CRUD, modals, permissions, iframe, canvas,
intentional defects). Its README explains features and identity conventions;
`KNOWN_ISSUES.md` lists the planted bugs and is deliberately never fed to the AI
context. See [ADR-0010](docs/adr/ADR-0010-benchmark-strategy.md) for the benchmark
strategy (ERPNext remains the real-world target).

## Documentation

- [User guide](docs/USER_GUIDE.md) — end-to-end workflow, start to finish.
- [Architecture](docs/ARCHITECTURE.md) — packages, contracts, data model, flows.
- [Roadmap](docs/ROADMAP.md) — phases, tasks and acceptance criteria.
- [Critical analysis](docs/analysis.md) — risks, contradictions, open decisions.
- [ADRs](docs/adr/) — formal architecture decisions (0001–0012).
- [CHANGELOG](CHANGELOG.md) — release history.

## License

No license file yet — add one before publishing commercially.
