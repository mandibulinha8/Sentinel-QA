# ADR-0009 — Logging estructurado con pino, correlation IDs y exportación JSONL

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§17 exige logging estructurado de todas las operaciones importantes, correlación extremo a extremo de tareas
inteligentes (objetivo → contexto → peticiones → respuestas → tool calls → acciones → validaciones → artefactos →
resultado), exportación en JSONL y sanear secretos.

## Decisión
- **pino** como logger base (JSON estructurado, alto rendimiento, child loggers).
- Todo trabajo importante recibe un **correlationId** (prefix `cor_` + nanoid); viaja en child loggers
  (`logger.bind({ correlationId })`) y se persiste en `ai_calls`, `jobs`, `job_events`, `audit_log` y artifacts.
- Eventos de dominio (decisiones estructuradas, tool calls, acciones de navegador, validaciones) se publican a
  `job_events`/`audit_log` además del log de proceso: la UI y la exportación no dependen del stdout.
- **Sanitización**: `sanitize()` en core aplica redacción por patrón (apiKey, bearer, password, secret, tokens
  JWT…) y por clave conocida antes de cualquier log/persistencia; los valores cifrados nunca se descifran en logs.
- Exportación: endpoint/comando que emite trazas completas de un job/tarea en **JSONL** + versión legible
  (Markdown/HTML) para revisión humana.
- Métricas de rendimiento por operación (duraciones, tokens) para identificar cuellos de botella (§18).

## Alternativas consideradas
- winston: más pesado y menos estructurado por defecto; pino gana en rendimiento y child loggers.
- Solo logs de proceso sin eventos persistidos: la UI y la trazabilidad necesitarían parsear stdout; descartado.

## Consecuencias
- Cada paquete recibe su logger via factory de core (nivel configurable).
- El coste de sanear es despreciable comparado con el riesgo de filtrar secretos.
- Las trazas exportadas son reproducibles y auditables (requisito de §17 y del benchmark).