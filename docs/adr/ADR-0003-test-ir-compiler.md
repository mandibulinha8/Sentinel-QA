# ADR-0003 — Test IR como fuente de verdad + compilador determinista

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
Las instrucciones (§10, §11) prohíben que la IA genere libremente código Playwright como mecanismo principal y
exigen tests exportables ejecutables con `npx playwright test` fuera de la plataforma.

## Decisión
- La **Test IR** (YAML/JSON validado con Zod, versionada por `schemaVersion`) es la fuente de verdad de los tests
  gestionados. La IA produce/consumes IR; nunca código libre como artefacto principal.
- Un **compilador determinista** (sin IA) transforma IR + Element Registry + fixtures en un proyecto Playwright
  estándar (package.json, playwright.config, specs, helpers de plantillas, elementos como constantes).
- El código generado es legible, tipado, idiomático y **autosuficiente**: solo importa `@playwright/test` y
  archivos del propio proyecto generado.
- **Escape hatch**: paso `script` que invoca funciones de módulos TypeScript explícitamente confiables
  (`extensions/`) del proyecto generado. La IR no incluye expresiones JS arbitrarias ni bucles; solo
  `if/else` acotado, plantillas `{{var}}` y sub-flujos parametrizados (`runFlow`).
- Compilación **incremental**: hash de (IR + elementos referenciados + flows + fixtures); solo se recompilan
  tests afectados.
- El validador del compilador ejecuta typecheck del generado y, opcionalmente, ejecución real (fase 1 runner).

## Alternativas consideradas
- Generar código directamente con IA y guardarlo: pierde reproducibilidad y exportabilidad limpia; viola §11.
- IR como lenguaje de Turing-completo: las instrucciones lo advierten explícitamente (§10); el escape hatch
  cubre el 5% de casos que no caben.
- Ejecutar IR en runtime (intérprete): acopla los tests exportados a la plataforma; se pierde `npx playwright test`.

## Consecuencias
- La expresividad de la IR está acotada y se extiende solo con justificación documentada.
- Los tests generados son código Playwright normal: cualquier QA los mantiene sin la plataforma.
- Cambios en elementos disparan recompilación selectiva (mecanismo de hashes).