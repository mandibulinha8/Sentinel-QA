# SentinelQA

Plataforma de QA Automation asistida por IA con **ejecución determinista**: Playwright como motor de
automatización y una capa inteligente (descubrimiento, diseño, generación, diagnóstico, mantenimiento) que
nunca interviene en la ejecución de los tests.

> Estado: **Fase 10 — Product integration** (Dashboard agregado, exportación de tests como Playwright nativo, benchmark de rendimiento medido, documentación de usuario). Fases 0–9 completas.
> Ver `docs/ROADMAP.md` para el plan completo y `docs/ARCHITECTURE.md` para el diseño.

## Requisitos

- Node.js >= 22.5 (desarrollado con Node 26; usa `node:sqlite` nativo)
- pnpm >= 9

## Inicio rápido

```bash
pnpm install
pnpm build                    # compila todos los paquetes (tsc -b, orden topológico)
pnpm test                     # tests unitarios/de integración (Vitest)
pnpm dev                      # API server (127.0.0.1:8080) + UI web (localhost:5273)
```

Overrides por entorno: `SENTINELQA_DATA_DIR`, `SENTINELQA_SERVER_PORT`, `SENTINELQA_SERVER_HOST`,
`SENTINELQA_LOG_LEVEL`, `SENTINELQA_HEADLESS`.

## Scripts de verificación

```bash
pnpm acceptance:phase1        # IR a mano → proyecto Playwright → ejecución real contra reference-app
pnpm acceptance:phase2        # IA simulada local + jobs vía API + reinicio + SSE + defensa de inyección
pnpm acceptance:phase3        # exploración real (Chromium) → KB persistida → dedup/churn → UI con grafo
pnpm acceptance:phase4        # grabación manual → IR → compilar/typecheck/ejecutar + registry con evidencia
pnpm acceptance:phase5        # requisitos → test cases (técnicas formales + IA simulada) + redundancia + aprobación
pnpm acceptance:phase6        # casos aprobados → IR → compilación → ejecución + bug intencionado → functional regression
pnpm acceptance:phase7        # grounding visual: canvas → coordenadas reales, DOM fallback, Liquid Fusion simulado
pnpm acceptance:phase8        # calidad: informe real por suite, test debilitado marcado, mutation detectada
pnpm acceptance:phase9        # mantenimiento: locator change → diagnóstico + propuesta + verde + revert; funcional no reparado
pnpm benchmark:performance    # rendimiento de suite vs. Playwright manual equivalente
pnpm generate:demo            # compila la IR de aceptación a generated/demo-project/ (inspección)
SENTINELQA_E2E=1 pnpm vitest run packages/browser packages/explorer packages/server packages/recorder packages/visual apps/web   # e2e con Chromium real
```

## Estructura

```
packages/   Código del framework (@sentinelqa/*)
apps/       reference-app (benchmark de desarrollo), web (UI), benchmark (ERPNext, fases futuras)
scripts/    dev server y scripts de aceptación
docs/       ARCHITECTURE.md · ROADMAP.md · analysis.md · adr/
```

## Documentación

- [Guía de usuario](docs/USER_GUIDE.md) — flujo completo de trabajo de punta a punta.
- [Análisis crítico](docs/analysis.md) — riesgos, contradicciones y decisiones pendientes.
- [Arquitectura](docs/ARCHITECTURE.md) — paquetes, contratos, modelo de datos, flujos.
- [Roadmap](docs/ROADMAP.md) — fases, tareas y criterios de aceptación.
- [ADRs](docs/adr/) — decisiones arquitectónicas formales.