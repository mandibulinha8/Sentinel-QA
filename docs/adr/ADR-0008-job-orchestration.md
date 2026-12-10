# ADR-0008 — Orquestación de jobs in-process con estado persistente

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§7 exige exploración pausable/reanulable/cancelable; §1 pide evitar microservicios y dependencias innecesarias en
fases iniciales. Las tareas IA/larga duran minutos y deben ser observables y controlables.

## Decisión
- `@sentinelqa/runtime` implementa un **job manager in-process**: cola en memoria + estado persistente en
  SQLite (`jobs`, `job_events`).
- Máquina de estados: `queued → running → (paused ⇄ running) → cancelling → cancelled | finished | failed`.
- Los jobs consultan la señal de control (pausa/cancelación) en **puntos de control** (entre acciones de
  exploración, entre llamadas IA, entre pasos de build).
- Heartbeat periódico; al arrancar el proceso, jobs `running` huérfanos se marcan `failed` (recuperables a mano)
  — no se re-ejecutan automáticamente para evitar efectos duplicados.
- Progreso y eventos publicados por SSE para la UI (Browser Workspace, AI Activity, Dashboard).
- Sin Redis/colas externas/Bull: el volumen (decenas de jobs concurrentes por proyecto) no lo justifica.

## Alternativas consideradas
- Worker queue externa (BullMQ+Redis): infraestructura adicional prohibida en fase inicial; se reconsidera solo
  si se requiere ejecución distribuida.
- Hilos workers de Node: los jobs son I/O-bound (red, navegador, IA); async+budgets basta y es más simple.

## Consecuencias
- Reiniciar el server interrumpe jobs en curso (marcados failed, con traza); aceptable y documentado.
- La concurrencia de jobs se limita por configuración para no saturar navegador/proveedor IA.
- Cancelación es cooperativa y acotada en tiempo (timeout de force-kill).