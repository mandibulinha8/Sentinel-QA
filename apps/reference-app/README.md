# SentinelQA Reference App

Reference web app used to develop and objectively evaluate the framework
(see `docs/adr/ADR-0010-benchmark-strategy.md`). ERPNext remains the main real-world
benchmark; this app is the deterministic development/CI environment.

## Features

- **Login** with validation, accessible errors (`role=alert`) and a sessionStorage
  session. Demo accounts: `admin@reference.local / Admin#123` (admin role) and
  `user@reference.local / User#123` (user role).
- **SPA** with hash navigation (`#/login`, `#/dashboard`, `#/profile`) and route
  guards.
- **Customer CRUD**: dynamic table with search, status filter, modal-based
  create/edit, two-step delete confirmation (admin only), API validations
  (including duplicate email) and async states (loading/error/retry).
- **Permissions**: the `user` role does not see the delete action.
- **Same-origin iframe** (`/iframe-inner.html`) with an echo demo for cross-frame
  automation.

## Semantic identity conventions

- Stable `data-testid` on every interactive element (`login.email`, `customers.add`,
  `customer-form.submit`, …).
- Accessible roles and labels (`<label htmlFor>`), `role="alert"`/`role="status"` on
  messages, `aria-live` on the iframe echo.
- Deterministic data: fixed seeds, simulated 250 ms latency.

## Development

```bash
pnpm install          # from the monorepo root
pnpm --filter @sentinelqa/reference-app dev       # http://localhost:5173
pnpm --filter @sentinelqa/reference-app build
pnpm --filter @sentinelqa/reference-app preview   # http://localhost:5173
pnpm --filter @sentinelqa/reference-app typecheck
```

## Warning

Intentional defects are documented in `KNOWN_ISSUES.md`; that file is deliberately
never part of the context the framework's AI receives during evaluations.
