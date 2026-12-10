# SentinelQA

Plataforma de QA Automation asistida por IA con **ejecución determinista**: Playwright como motor de
automatización y una capa inteligente (descubrimiento, diseño, generación, diagnóstico, mantenimiento) que
nunca interviene en la ejecución de los tests.

> Estado: **Fase 0 — cimientos** (monorepo, contratos, persistencia, configuración, logging).
> Ver `docs/ROADMAP.md` para el plan completo y `docs/ARCHITECTURE.md` para el diseño.

## Requisitos

- Node.js >= 22.5 (desarrollado con Node 26; usa `node:sqlite` nativo)
- pnpm >= 9

## Inicio rápido

```bash
pnpm install
pnpm build     # compila todos los paquetes (tsc -b, orden topológico)
pnpm test      # tests unitarios/de integración (Vitest)
```

## Estructura

```
packages/   Código del framework (@sentinelqa/*)
apps/       reference-app (benchmark de desarrollo) y benchmark (ERPNext)
docs/       ARCHITECTURE.md · ROADMAP.md · analysis.md · adr/
```

## Documentación

- [Análisis crítico](docs/analysis.md) — riesgos, contradicciones y decisiones pendientes.
- [Arquitectura](docs/ARCHITECTURE.md) — paquetes, contratos, modelo de datos, flujos.
- [Roadmap](docs/ROADMAP.md) — fases, tareas y criterios de aceptación.
- [ADRs](docs/adr/) — decisiones arquitectónicas formales.