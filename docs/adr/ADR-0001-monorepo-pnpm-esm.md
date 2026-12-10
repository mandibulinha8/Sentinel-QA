# ADR-0001 — Monorepo con pnpm workspaces, ESM y build por paquete

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
El framework tiene ~15 subsistemas con responsabilidades claramente delimitadas (instrucciones §1). Se necesita
aislar dependencias, permitir builds/tests por paquete y mantener un grafo de dependencias explícito.

## Decisión
- **pnpm workspaces** como herramienta de monorepo (rápido, disk-efficient, `workspace:*` para deps internas).
- **ESM** en todos los paquetes (`"type": "module"`, `module: NodeNext` en TypeScript).
- Cada paquete compila con `tsc` a `dist/` y expone subrutas vía `exports`. Los paquetes se crean cuando su fase
  los necesita (no scaffolding vacío anticipado).
- **Vitest** resuelve `@sentinelqa/*` hacia el **código fuente** (alias en configuración raíz) para que los tests
  no dependan de builds previos; los runtime (server, scripts) usan los builds o `tsx` en dev.
- Sin Turborepo/Nx inicial: `pnpm -r --workspace-concurrency=1 run build` respeta orden topológico; si el build
  se vuelve cuello de botella se evalúa Nx después (no es decisión bloqueante).

## Alternativas consideradas
- npm workspaces: menos eficiente en links/hoisting; descartado por preferencia de pnpm (ya instalado).
- Turborepo/Nx: más infraestructura de la necesaria en fase 0; se reconsidera si hace falta cache/remote.
- CJS: descartado; Playwright y el ecosistema actual son ESM-first.

## Consecuencias
- Depósitos internos explícitos y verificables; imports entre paquetes solo vía nombres `@sentinelqa/*`.
- Tests rápidos sin build; producción exige `pnpm build`.
- Node ≥ 22.5 requerido (por `node:sqlite`, ver ADR-0002); entorno actual: Node 26.