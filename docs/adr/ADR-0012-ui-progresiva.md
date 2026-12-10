# ADR-0012 — UI: React + Vite + React Flow sobre API real, entrega progresiva por fase

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§16 fija stack (React, Vite, React Flow) y 13 secciones, con la regla "la interfaz debe reflejar datos reales del
backend; no mocks de funcionalidades implementadas". §20 exige construir la interfaz progresivamente en cada fase.

## Decisión
- SPA **React + Vite + TypeScript**; **React Flow** para Knowledge Graph, flujos y visualización de exploración;
  React Router para navegación; TanStack Query para data fetching/caché del cliente (ligero, sin estado global
  innecesario).
- En dev: Vite dev server con proxy `/api` → Fastify. En producción: Fastify sirve el build estático (un solo
  proceso/producto distribuible).
- **Regla anti-mocks**: cada sección de la UI se implementa cuando su backend existe; las secciones futuras no se
  muestran (o se muestran como "no disponible en esta fase"), nunca con datos falsos.
- Entrega progresiva (mapeada a fases):
  - Fase 2: Projects, Settings, AI Activity, Jobs (con progreso SSE).
  - Fase 3: Application Explorer + Knowledge Graph.
  - Fase 4: Recorder + revisión de grabaciones.
  - Fase 5: Requirements + Test Cases.
  - Fase 6: Test Builder (editor IR + preview de código compilado).
  - Fase 7+: Browser Workspace (streaming de capturas SSE), Element Registry completo.
  - Fase 8-9: Test Runs, Quality, Maintenance.
  - Fase 10: Dashboard global y pulido UX.
- Componentes compartidos (tablas, formularios, estados vacíos, badges de procedencia/estado) desde el inicio en
  `web/src/components`.

## Alternativas consideradas
- Next.js/SSR: no necesaria (app interna), añade complejidad; Vite SPA + Fastify estáticos es más simple.
- Mocks MSW para "ver la UI antes": viola la regla anti-mocks; se descarta (los tests de UI pueden usar
  fixtures, pero la app nunca simula funcionalidad implementada).

## Consecuencias
- La UI siempre es fiel al backend; los bugs de integración se ven pronto.
- React Flow se usa solo donde aporta (grafos/flujos); el resto es UI estándar.
- El streaming del navegador (Browser Workspace) depende del SSE de jobs/capturas (ADR-0008).