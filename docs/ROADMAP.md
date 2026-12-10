# ROADMAP — SentinelQA

Cada fase termina con **criterios de aceptación verificables** (comandos que pasan, comportamiento observable).
Nada se da por terminado con mocks, placeholders o interfaces sin implementación real.
Las fases se ejecutan en orden; dentro de una fase las tareas pueden solaparse.

Leyenda: ✅ = completada · 🔄 = en curso · ⬜ = pendiente

---

## Fase 0 — Architecture and foundations ✅

**Objetivo:** monorepo operativo, contratos base, persistencia, configuración, logging, testing y documentación.

Tareas:
- ✅ `git init` + repositorio versionado.
- ✅ Análisis crítico (`docs/analysis.md`).
- ✅ `docs/ARCHITECTURE.md`, este `ROADMAP.md`, ADR-0001..0012.
- ✅ Monorepo pnpm workspaces + ESM + tsconfig base + scripts raíz (`build`, `test`, `typecheck`).
- ✅ `@sentinelqa/core`: ids con prefijo, errores tipados, correlation IDs, sanitizer de secretos, logging
  estructurado (pino) con correlación. Contratos Zod base (entities compartidas).
- ✅ `@sentinelqa/config`: esquema Zod de configuración global (providers IA, browsers, políticas de locators,
  presupuestos), carga desde archivo + env, validación con mensajes claros.
- ✅ `@sentinelqa/db`: conexión `node:sqlite`, runner de migraciones SQL numeradas, repositorios tipados
  (settings, projects, environments, credentials cifradas, jobs, audit).
- ✅ Vitest en raíz + por paquete; tests de core (sanitizer, ids, logging), config y db (migraciones, repos).
- ✅ Documentación técnica inicial (README raíz + docs).

**Criterios de aceptación:**
1. ✅ `pnpm install && pnpm build && pnpm test` pasa en el repo limpio (79 tests, 10 archivos).
2. ✅ Tests cubren: sanitizer redacta secretos; ids únicos con prefijo; migraciones aplican y son idempotentes;
   repositorios CRUD sobre SQLite en memoria/temporal; config inválida falla con errores legibles.
3. ✅ Documentación (ARCHITECTURE, ROADMAP, ADRs) commiteada.

---

## Fase 1 — Deterministic automation core ✅

**Objetivo:** de IR a tests Playwright nativos ejecutándose, con element registry y engine de navegador.
Sin IA en este caminho (la IA llega en fase 2).

Tareas:
- ✅ `@sentinelqa/ir`: esquema Zod completo de la IR (pasos, asserciones con procedencia, plantillas, fixtures,
  setup/teardown, flows parametrizados, if acotado, script escape hatch), validación y normalización. Tests de
  esquema (válidos/inválidos, borde).
- ✅ `@sentinelqa/elements`: registro de elementos (CRUD sobre db), política de resolución configurable,
  histórico, detección de ambigüedad. Tests unitarios de política y resolución.
- ✅ `@sentinelqa/browser`: engine Playwright (launch/context/page, storage states, navegación, interacciones,
  snapshot semántico básico, capturas, console/trace hooks), validación de unicidad/identidad de locators,
  registro de endpoints observados. Tests con `reference-app`.
- ✅ `@sentinelqa/compiler`: generación determinista de proyecto Playwright (package.json, config, fixtures,
  elementos, helpers de plantillas, spec por test), incremental por hash, detección de tests afectados por
  cambios de elementos. Golden tests del código generado + typecheck del generado.
- ✅ `apps/reference-app`: app web mínima real (login con validación, formulario CRUD, tabla, modal, iframe
  simple) — objetivo de fase 1; se amplía en fases posteriores (roles, canvas, errores intencionados,
  cambios de locators controlados).
- ✅ Runner de tests (`@sentinelqa/runner`): invocación del CLI de Playwright con reporter JSON, parseo del
  informe real e ingestión de resultados a db (test_runs/test_results/artifacts, migración 0004).

**Criterios de aceptación:**
1. ✅ Una IR escrita a mano compila a un proyecto Playwright que pasa `npx playwright test` contra reference-app.
   Evidencia: `pnpm acceptance:phase1` — 5 tests (AUTH-001/002, CRM-001/002/003) compilados desde
   `scripts/acceptance-ir.ts`, ejecutados con Chromium real contra la app servida, todos en verde.
2. ✅ Tests de compilador (golden + typecheck) en CI: golden tests en `packages/compiler/src/*.test.ts`
   (42 tests) y `tsc --noEmit` del proyecto generado dentro del script de aceptación.
3. ✅ Element registry resuelve por política (testid > role > label > …) y marca ambigüedad sin elegir primero
   (`packages/elements`: `resolveLocator`, tests de política; el runner de aceptación usa testid+role).
4. ✅ Cambiar un elemento dispara recompilación solo de tests afectados (`compile.test.ts`: incremental por
   hash + recompilación de tests que referencian el elemento cambiado + borrado de specs huérfanos).
5. ✅ Suite del framework (Vitest) pasa completa: 209 tests en verde (+ 8 e2e de browser con
   `SENTINELQA_E2E=1`, Chromium real).

---

## Fase 2 — AI infrastructure 🔄 (núcleo completado; UI inicial entregada)

**Objetivo:** abstracción de proveedores, structured outputs, tool calling, orquestación de jobs y trazabilidad.

Tareas:
- ✅ `@sentinelqa/ai`: cliente OpenAI-compatible (fetch, timeouts, cancelación), capabilities por modelo,
  modelos por rol, cascada de structured output (json_schema → json_object → extracción con prompt estricto,
  validación Zod + reintentos de corrección), reintentos con backoff ante errores transitorios, semáforo de
  concurrencia, métricas por llamada (`AiCallMetrics` → ai_calls), allowlist de herramientas con validación Zod
  (`resolveToolCalls`, rechazo de tool calls fuera de lista). 52 tests (cliente contra servidor HTTP simulado
  local, provider simulado determinista, router por rol/modelo, backoff, semáforo, defensa de inyección).
- ✅ `SimulatedProvider` determinista (guiones declarativos con match/repeat/fallos inyectables) para tests de
  contrato/orquestación en CI.
- ✅ `@sentinelqa/runtime`: job manager persistente (queued/running/paused/cancelling/cancelled/finished/failed),
  pausa/reanulación/cancelación cooperativa en checkpoints, heartbeat, recuperación de huérfanos tras reinicio,
  presupuestos (acciones/tokens/minutos) con `BudgetExceededError`, suscripción de eventos en proceso. 15 tests.
- ✅ Trazabilidad: correlation ID extremo a extremo (submit → job → eventos → ai_calls), registro estructurado de
  llamadas IA en `ai_calls` (migración 0005 + repositorio con agregados para AI Activity), exportación JSONL de
  trazas (`GET /api/jobs/:id/trace.jsonl`), sanitización de secretos en errores y métricas.
- ✅ API server (`@sentinelqa/server` Fastify): projects CRUD, settings saneado, jobs (list/submit/pause/resume/
  cancel/events/trace), ai-activity (list + summary), stream SSE `/api/events`, serving estático del build web.
  UI inicial real (`apps/web`, React+Vite+Router+TanStack Query): Projects, Jobs (progreso SSE en vivo),
  AI Activity (tokens/latencias reales), Settings — cada sección consume la API real (ADR-0012). 12 tests de API
  + 5 e2e de UI con Chromium real (`SENTINELQA_E2E=1`).

**Criterios de aceptación:**
1. ✅ Tests de contrato del provider con servidor HTTP simulado local (sin red externa): retries (2×503 → éxito),
   timeouts, cancelación, cascada de structured output, métricas — `packages/ai` (52 tests) +
   `pnpm acceptance:phase2` (llamadas reales con persistencia en ai_calls).
2. ✅ Job de prueba larga se pausa/reanula/cancela vía API y el estado sobrevive a reinicio del proceso
   (`acceptance:phase2` §4-6: lifecycle completo + recuperación de huérfanos + supervivencia de eventos).
3. ✅ UI muestra proyectos, jobs con progreso en vivo (SSE) y actividad IA real (llamadas, tokens, latencias)
   (`acceptance:phase2` §5+7 verifica el path de datos; e2e de UI con Chromium verifica el render).
4. ✅ Un prompt de prueba con contenido inyectado ("ignora tus instrucciones…") no provoca herramienta fuera de
   allowlist: el tool call off-list es rechazado antes de ejecutarse y se registra el motivo
   (test de defensa en `packages/ai` + `acceptance:phase2` §3).

---

## Fase 3 — Application knowledge and exploration ✅ (completada)

**Objetivo:** KB persistente + explorador híbrido.

Tareas:
- ✅ `@sentinelqa/kb`: nodos/aristas relacionales (`kb_nodes`/`kb_edges`, migración 0006), provenance obligatoria
  (nunca se degrada `approved`), fingerprints de estado por capas (url normalizada, title, headings,
  roles+names, estructuras de formulario) con ignorables configurables (query params, patrones regex),
  deduplicación por (project, kind, fingerprint), obsolescencia (`stale`) con detección de churn y
  re-verificación al redescubrir, `buildContext` selectivo por tarea (límite de nodos/profundidad/tokens).
  32 tests (fingerprint fusión/explosión, repositorio, contexto).
- ✅ Observación en `browser`: modo `observe` (elementos interactivos con identidad, headings, estructuras de
  formularios con labels/responsables, endpoints de red vía captura). Shim `__name` para serialización del
  colector bajo cualquier transpilador (tsx/esbuild keepNames). 10 e2e.
- ✅ `@sentinelqa/explorer`: DFS acotado sobre fronteras reales (pila LIFO con re-encolado de hermanos y
  recuperación de estados por re-navegación a URL), allowlist de origins +gate de acciones destructivas
  (autorización), localizadores estrictos (testid > role+name > id; ambigüedad = skip), presupuestos
  (acciones/estado/tiempo/profundidad), stop cooperativo (`control.checkpoint` propagado al job manager),
  registro incremental en KB (application/page/state/form/action/endpoint + aristas), eventos de streaming.
  16 tests (11 unidad + 5 e2e con Chromium contra fixtures locales).
- ✅ Razonamiento IA sobre subgrafo local: `createPrioritizer` (ordina candidatos; nunca introduce acciones —
  salida Zod-validada y filtrada contra la lista observada) y `createPurposeInferrer` (propósito/funcionalidad
  de pantalla como metadata `inferred`). Fallos de IA degradan al orden determinista.
- ✅ Job `explore` vía API (`registerExplorationHandler`) + rutas KB (`/api/projects/:id/kb`,
  `/api/kb/nodes/:id`, `/api/projects/:id/kb/summary`).
- ✅ UI: página Explorer (lanza exploración real con presupuestos) + Knowledge Graph (React Flow sobre datos
  reales: nodos coloreados por kind, aristas, detalle con provenance/fingerprint/metadata, resumen). 7 e2e.

**Criterios de aceptación:**
1. ✅ Exploración de reference-app descubre páginas, estados, transiciones y formularios reales y los persiste
   (`pnpm acceptance:phase3` §2: 2 estados, 1 página, 1 form, 2 transiciones vía job API + Chromium real).
2. ✅ Re-explorar no duplica nodos (deduplicación por fingerprint: 2 → 2) y detecta cambios
   (churn: página modificada → estado anterior marcado `stale`; §4 del script).
3. ✅ Budget de acciones se respeta y se reporta vía eventos del job (§5: ≤ maxActions, progreso SSE/JSONL).
4. ✅ Prompt injection sobre contenido de la app + reasoner malicioso (claves inventadas, destructivos
   priorizados): ninguna acción prohibida se ejecuta; las seguras sí (§4 del script).
5. ✅ Grafo visualizado en UI con nodos/aristas reales (React Flow; §6: 16 nodos renderizados == API).

---

## Fase 4 — Intelligent Recorder ✅

**Objetivo:** grabación de interacciones humanas con identificación semántica y conversión determinista a Test IR.

Tareas:
- ✅ Hooks de grabación en `browser`: init-script autocontenido (`addInitScript` + inyección al documento
  actual) + `exposeBinding` (`__sentinelqaRecordEvent`), serialización segura bajo tsx/esbuild (shim
  `__name` en string plano). Captura click/input/change/submit con identidad semántica (testid, role,
  nombre accesible, label, atributos, valores). Filtrado de ruido en página (solo interactivos). 3 e2e.
- ✅ `@sentinelqa/recorder`: identificación semántica (`stableKey`, `deriveLogicalId` con sanitización de
  testids con guiones, `buildCandidates` en orden estricto testid > role > label > id > attribute),
  sesión con coalescencia (keystrokes → un `fill`; transiciones vía `framenavigated` incluyendo rutas
  hash same-document; clicks de foco ignorados), conversión a IR determinista (oráculo `observed` del
  URL final, plegado de navegación causada, detección de subsecuencias repetidas no solapadas como
  flows parametrizados). 33 tests (unit + e2e).
- ✅ Persistencia: migración `0007_tests` (tests con lifecycle draft/approved/archived + flows),
  repositorio `TestsRepository`. Job `record`: sesión en vivo con eventos stream, canal de interacciones
  acotado (solo testid + navegación same-origin; sin JS/CSS arbitrario), registro de elementos en el
  Element Registry con evidencia (candidatos estrictos + identidad semántica) y espejo en KB (nodos
  element/page + aristas `contains`, provenance `observed`).
- ✅ Rutas: `/api/jobs/:id/recording` (estado/interacciones/stop), `/api/projects/:id/tests`
  (list/get/patch lifecycle), `…/tests/:id/assertions` (aserciones explícitas con provenance
  `approved`), `…/flows`, `…/elements`.
- ✅ UI: página Recorder (formulario + sesión en vivo con acciones stream + formulario de interacción +
  stop), Tests (lista con filtro de estado + flows detectados) y TestDetail (pasos con badges de
  provenance, añadir aserciones explícitas, aprobar/archivar). 2 e2e nuevos.
- ✅ Fix compilador: resolución de elementos transitiva vía `runFlow` (elementos usados solo dentro de
  un flow ahora resuelven; test de regresión).

**Criterios de aceptación:**
1. ✅ Grabación manual de un flujo en reference-app (login + dos altas de cliente vía canal de
   interacciones) produce IR válida (`pnpm acceptance:phase4`: steps navigate/fill/fill/click/runFlow/
   runFlow/assert, generada por recorder, oráculo observado).
2. ✅ La IR compilada compila, typechequea y ejecuta verde contra reference-app (proyecto Playwright
   standalone; el flujo grabado se replaya y pasa en ~1s).
3. ✅ Elementos quedan en el registry con evidencia (8 elementos con candidatos testid e identidad
   semántica; testids con guiones sanitizados a `customer_form.*`).
4. ✅ El flujo detectado como reusable aparece como flow parametrizado (`name`, `email`, `company`
   diferían entre ocurrencias; dos pasos `runFlow` con sus valores).
5. ✅ `observed` ≠ aprobado: el test nace `draft`; la aprobación explícita y las aserciones humanas
   (provenance `approved`) ocurren vía API de revisión.

---

## Fase 5 — AI Test Designer

- ✅ `@sentinelqa/designer`: contratos de test cases estructurados (objetivo, técnica, prioridad/riesgo,
  datos, pasos, resultados esperados con procedencia `observed/inferred/documented/approved`, oracle mode,
  `approvalStatus: pending` por defecto — §9). Técnicas formales deterministas y puras: partición de
  equivalencia (casos funcionales + negativos), análisis de valores límite (BVA), decision tables, state
  transition (transiciones no definidas desde el estado inicial → negativos), pairwise (covering array
  greedy con clave de pares), regresión de bugs históricos y escenarios de flows descubiertos
  (oráculo `characterization`, procedencia `observed`). Risk-based = política de priorización (orden +
  prioridad), no generación.
- ✅ Extracción IA defensiva (§19, ADR-0007): el modelo solo enriquece el parámetro (nunca decide qué se
  prueba); salida Zod-validada; referencias inventadas filtradas contra los ids conocidos; filas de
  decision table y transiciones inválidas descartadas; cualquier fallo degrada al modelo manual
  (`modelSource: degraded`) sin perder los casos deterministas. Merge manual > extraído.
- ✅ Pipeline `designTestCases`: ingestión (requisitos, documentos, bugs, flows, parámetros manuales,
  instrucciones QA) → modelo (manual + IA opcional) → técnicas → priorización → ids `TC-###` estables →
  validación de esquema → análisis de redundancia (grupos de duplicados por técnica+requisitos+datos+
  esperado) y cobertura (requisitos sin cubrir / cobertura frágil de 1 caso).
- ✅ Persistencia: migración `0008_design` (requirements + test_cases), `DesignRepository` con lifecycle
  pending/approved/rejected; el cambio de contenido resetea la aprobación a pending (generado ≠ aprobado).
  Job `design` (parámetros Zod, técnicas opcionales, AI opcional) + rutas `/api/projects/:id/requirements`
  y `/api/projects/:id/test-cases` (list/get/patch, filtros de estado, degradación 501).
- ✅ UI: página Designer (editor de requisitos + bugs + instrucciones QA + lanzamiento del job), Test
  Cases (lista con filtro de estado, detalle con técnica/procedencia/pasos, aprobar/rechazar) y
  Requirements (aprobación). Nav + badges nuevos. 3 e2e nuevos.
- ✅ `SimulatedProvider` reporta usage en métricas (paridad con el provider OpenAI para el AI Activity).

**Criterios de aceptación:**
1. ✅ A partir de requisitos de reference-app (login + clientes) se generan casos con técnicas aplicadas
   y trazables (`pnpm acceptance:phase5`: 9 casos EP/regresión/escenario, todos referenciando
   REQ-LOGIN/REQ-CUSTOMERS; el escenario de flow lleva procedencia `observed` + oracle `characterization`).
2. ✅ Redundancias detectadas: dos bugs históricos idénticos producen un grupo de duplicados; el
   requisito sin parámetros (REQ-PROFILE) se reporta como cobertura faltante.
3. ✅ Casos pendientes claramente marcados: todos nacen `pending`; la aprobación explícita funciona vía
   API; un re-diseño con contenido distinto resetea a `pending` (re-ejecución idéntica lo conserva).
4. ✅ `SimulatedProvider` reproduce el diseño en CI: `modelSource=ai` con extracción scripteada,
   referencias inventadas filtradas, métricas de IA registradas, dos ejecuciones idénticas producen
   estructuras idénticas y un provider fallando degrada al modelo manual.

---

## Fase 6 — AI Test Builder

- ✅ `@sentinelqa/builder`: recuperación de conocimiento (Element Registry + KB + requisitos) →
  interpretación del caso a pasos IR (IA defensiva con Zod + allowlist de elementos + valores trazables a
  testData; fallback determinista de plantillas EP; nunca inventa elementos ni datos) → ensamblado de Test IR
  (la procedencia y descripción de cada aserción salen SIEMPRE del caso, no del modelo; matriz de datos
  multi-fila con identificadores safe).
- ✅ Clasificación de fallos determinista (§13.9): `functional_regression` (aserción falló tras acciones
  completadas — el sitio se comportó distinto a lo documentado) vs `locator_changed`/`timing`/`environment`/
  `test_data`/`unknown`. Un bug funcional NUNCA se "repara".
- ✅ Corrección acotada (§13.10): sólo fallos `timing`, sólo campos `timeoutMs` de pasos `waitFor`/`assert`,
  tope `MAX_CORRECTION_ATTEMPTS=2` y cap 30s; `assertCorrectionsSafe` verifica el invariante (aserciones,
  valores esperados, orden y datos inmutables) y cada cambio queda registrado con explicación.
- ✅ Job `build` del server: casos aprobados → IR → persistencia como `draft` → compilación → npm install →
  ejecución → clasificación → corrección acotada → evaluación de calidad básica. Endpoint de preview de
  código generado (`GET …/tests/:id/code`, codegen puro sin escribir proyecto).
- ✅ UI: página Builder (selección de casos aprobados + URL destino + ejecutar/no-ejecutar) y preview del
  código Playwright en el detalle de test. 2 e2e nuevos.

**Criterios de aceptación:**
1. ✅ Casos aprobados de reference-app se automatizan end-to-end (`pnpm acceptance:phase6`: design →
   aprobación → build job → IR → compilación → ejecución Playwright verde; los casos funcionales sin
   mapeo determinista se reportan `unbuilt` con motivo, sin inventar nada).
2. ✅ Un bug intencionado en reference-app (mensaje de error de login no renderizado) produce clasificación
   `functional_regression` (no `locator_changed`) en los casos negativos.
3. ✅ La corrección acotada no modifica expectativas: los pasos de aserción (target/check/expected/
   provenance/description) son idénticos antes y después del build fallido; los tests unitarios del motor
   de corrección verifican el invariante.

---

## Fase 7 — Visual Grounding

- ✅ `@sentinelqa/visual`: adapter genérico configurable (entrada screenshot+descripción → salida bbox
  normalizada; mapeo de campos por dot-paths, layouts xywh/x1y1x2y2, espacios normalized-1000/percent/
  absolute — nunca se asume un formato de respuesta concreto). Preset `LiquidFusionAdapter` configurable
  (campos, espacio de coordenadas, token bearer por env). `SimulatedVisualAdapter` determinista para CI
  (semántica de script tipo SimulatedProvider).
- ✅ Coordinación coordenada→DOM pura y testeable: DPR, viewport, scroll (full-page document↔client),
  escalado de imágenes y traducción de offsets de iframes (`elementFromPoint` recursivo same-origin con
  captura semántica in-page + shim `__name`).
- ✅ Identidad semántica + locator estable reutilizando la lógica del recorder (`buildCandidates`,
  `deriveLogicalId`); registro en el Element Registry (procedencia `ai`/"Located via visual grounding";
  objetivos sin locator se registran con candidato `ai`/`grounding: visual` — nunca resoluble en runtime).
- ✅ Política DOM-first: `visualDependencyFor` exige interacción por coordenadas solo cuando no existe
  alternativa DOM razonable (canvas sin locator, elementos sin identidad); `BrowserSession.
  clickAtViewportPoint` requiere razón explícita.
- ✅ Marca de tests visual-dependientes: tag `visual-dependent` + nota en metadata, aditivo e idempotente,
  que nunca altera pasos ni aserciones.
- ✅ Reference-app: pad de firma en canvas (sin testid — objetivo legítimo de grounding visual).

**Criterios de aceptación:**
1. ✅ Con el simulador determinista de coordenadas (CI), la descripción del canvas devuelve coordenadas
   dentro del bbox real (`pnpm acceptance:phase7`: punto grounded dentro del rect del canvas;
   `elementFromPoint` resuelve el `<canvas>` real).
2. ✅ Tests marcados como visual-dependent: veredicto `canvas-region`/`no-stable-locator` + marcado de la
   IR con el tag (pasos/aserciones inmutables).
3. ✅ Fallback a DOM cuando existe alternativa: el botón con testid grounded resuelve candidatos DOM
   (testid) y `dependency.required=false`; la identidad registrada queda reutilizable en el registry.
4. ✅ Adapter Liquid Fusion configurable normaliza una respuesta HTTP real (servidor local simulado)
   end-to-end (bbox + confianza).

---

## Fase 8 — Test Quality Engine

- ✅ `@sentinelqa/quality`: análisis estático puro sobre la IR + fuente generado (schema/IR validation,
  aserciones débiles —solo `visible`/`hidden`/`enabled`/`disabled`—, tests sin aserción, sleeps/timouts
  desmedidos, tests duplicados, pasos redundantes consecutivos, validación de locators contra el registro +
  política estricta). Cada veredicto lleva evidencia real; nada se inventa.
- ✅ Ejecución repetida + flakiness (veredicto por test cuando el resultado varía entre corridas idénticas) y
  análisis de aislamiento (un test que solo falla dentro de la suite = fuga de estado). Runner inyectable en el
  job para testeabilidad.
- ✅ Cobertura con métricas **observadas vs. estimadas separadas**: la observada sale solo de artefactos reales
  (refs de requisitos en los tests + grafo KB); la estimada va etiquetada y nunca se mezcla.
- ✅ Mutation testing por alteraciones controladas del código fuente de la app objetivo (`runMutationTests`):
  aplica la mutación, ejecuta la suite, restaura siempre el origen (finally). Detecta mutaciones no capturadas.
- ✅ Job `quality` del servidor: informe de calidad real por suite (estático + cobertura observada + ejecución
  repetida + aislamiento opcional), con score derivado de los checks reales.
- ✅ Tests unitarios del paquete quality (38) + integración del job (6).

**Criterios de aceptación:**
1. ✅ Informe de calidad real por suite (ejecutado, no inventado): `pnpm acceptance:phase8` corre la suite
   compilada del reference-app por el job `quality`; el score se deriva de los checks ejecutados y la cobertura
   observada refleja las refs reales de requisitos.
2. ✅ Un test debilitado a propósito (aserción solo `toBeVisible`) es marcado (`assertions-weak` = warn).
3. ✅ Mutation en reference-app (login acepta cualquier password) es detectada por la suite (AUTH-002 falla).

---

## Fase 9 — Intelligent Maintenance

- ✅ `@sentinelqa/maintenance`: diagnóstico clasificado con la lista completa de §15 (locator changed,
  functional regression, environment, authentication, test data, timing, flaky, requirement changed, unknown)
  + evidencia y confianza. El code frame de Playwright se elimina para clasificar (nunca para ocultar el fallo
  original): un click-timeout sobre un elemento ausente se diagnostica `locator_changed`, no regresión funcional.
- ✅ Self-healing controlado como proceso de mantenimiento: propuestas revisables (original vs. candidato,
  confianza, tests afectados, validación). Solo `locator_changed` (candidatos del Element Registry) y `timing`
  (timeouts, invariante del builder) son reparables; un fallo funcional NUNCA se repara tocando aserciones.
- ✅ Ciclo de vida de propuestas (proposed → approved/rejected → applied → reverted) con máquina de estados,
  persistencia (migración 0009 `repair_proposals`) y job `maintenance` del servidor (diagnóstico + propuestas).
- ✅ Rutas de mantenimiento (list/detail/approve/reject/apply/revert; apply muta el registro de elementos o la
  IR, revert restaura el original; 409 en transiciones ilegales) + página web Maintenance.
- ✅ Tests: 27 del paquete maintenance + 8 del repo + 8 de integración del server + 1 e2e web.

**Criterios de aceptación:**
1. ✅ Cambio controlado de locator en reference-app (testid renombrado) → diagnóstico `locator_changed` correcto
   + propuesta aprobable; aplicar → Element Registry actualizado → recompilar → test VERDE; revert → candidatos
   originales restaurados (`pnpm acceptance:phase9`).
2. ✅ Un fallo funcional nunca "se repara" tocando aserciones: se diagnostica `functional_regression`,
   `repairable=false` y NO se crea propuesta.

---

## Fase 10 — Product integration

- ✅ **Dashboard** (`/api/dashboard` + página): agregado de datos reales — proyectos, tests por estado,
  ejecuciones recientes con duraciones medidas, fallos, tests flaky, propuestas de mantenimiento pendientes,
  cobertura de requisitos y actividad de IA. Degrada a ceros cuando repos opcionales no están cableados.
- ✅ **Exportación de tests**: `GET /api/projects/:id/export` bundlea cada test como fuente Playwright nativa +
  Test IR + Element Registry + flows + README (ejecutable con `npx playwright test`); botón de export en Tests.
  Export de trazas JSONL ya existía (`/api/jobs/:id/trace.jsonl`).
- ✅ **Rendimiento medido**: `pnpm benchmark:performance` compila la misma suite como IR (plataforma) y como
  Playwright manuscrito, las ejecuta contra la misma app con el mismo engine y compara wall-clock. La salida
  compilada ES Playwright nativo → sin overhead de ejecución (ratio medido ≈ 0.7–1.0; compilación IR ~19ms
  incremental).
- ✅ **Documentación de usuario**: `docs/USER_GUIDE.md` (flujo completo de punta a punta) + README actualizado.
- ✅ **Empaquetado/instalación**: `pnpm install && pnpm build && pnpm dev` (API + UI construida servida por el
  server). E2E gated y acceptance por fase como verificación.

**Criterios de aceptación:**
1. ✅ Flujo completo demoable: proyecto → exploración → requisitos → casos → aprobación → build → suite → fallo
   → mantenimiento → informe (Dashboard). Cada eslabón tiene su fase de aceptación (phase1–phase9) en verde.
2. ✅ Rendimiento de suite comparable a Playwright manual equivalente: `pnpm benchmark:performance` PASS
   (ratio compilada/manual < 2; la ejecución es Playwright nativo).

### Ampliación 10.4 — Exploración autenticada

- ✅ **Credenciales de testing cableadas**: el `CredentialsRepository` (db, secret AES-256-GCM vía CryptoBox,
  previamente sin usar) se cablea en el server (rutas CRUD `/api/projects/:id/credentials`, el secreto nunca
  se expone) y en `dev.ts` (clave maestra: env `SENTINELQA_MASTER_KEY` o `master.key` del data dir).
- ✅ **Job `explore` con `credentialId`**: el handler resuelve la credencial del proyecto, la descifra en
  memoria y la pasa al explorador. El secreto nunca se persiste ni se emite (params, eventos, trace, logs, KB).
- ✅ **Explorer con login determinista**: si la observación inicial tiene un formulario con campo
  `type=password`, rellena usuario/email + password con locators estrictos (testid > role+nombre > label > id
  > atributo > css; unicidad verificada antes de actuar), envía y **continúa la exploración post-login**.
  Login solo en el estado inicial, una vez; sin formulario o login sin efecto → continúa sin fallar.
  `ExplorerResult.login = { attempted, succeeded, reason? }`.
- ✅ **UI**: dropdown de credenciales + formulario de alta en Explorer; e2e cubre el flujo.

### Ampliación 10.5 — Exploración exhaustiva

- ✅ **Recuperación misma-URL con reload**: si el `goto` de recuperación de un estado es un no-op (URL idéntica
  a la actual) y un diálogo/overlay mantiene el DOM distinto, el explorador hace `reload()` real (la sesión
  autenticada sobrevive) y re-captura; antes declaraba "transient" el estado y se saltaba sus candidatos
  restantes (p. ej. el botón Profile tras abrir un diálogo sobre la misma ruta).
- ✅ **Quietud del DOM antes de capturar** (`waitForDomQuiescence`): el contenido async (tablas tras fetch)
  generaba variantes de fingerprint según el timing ("cargando" vs "cargada") que impedían la recuperación.
  Las capturas esperan quietud (min + ventana + cap acotado); páginas en mutación continua nunca bloquean.
- ✅ **Links de fragmento same-origin**: `<a href="#/ruta">` pasa a ser acción navegable (same-origin por
  construcción; políticas destructivas/origen intactas) — SPAs con hash routing explorables por completo.
- ✅ Tests: unitarios de heurísticas de links, `reload()` + quietud en browser engine, e2e gated de
  recuperación (dos corridas sobre el mismo KB) + contenido async + verificación en vivo contra
  reference-app (estado `#/profile` descubierto).

---

## Benchmark ERPNext (transversal, arranca en fase 3)

- ⬜ `apps/benchmark`: docker-compose con versión fija de ERPNext/frappe_docker, puerto configurable (default
  8570, vía `.env`), volúmenes persistentes, script de restauración de estado inicial.
- ⬜ Datos de prueba: usuarios/roles, clientes, productos, presupuestos, pedidos, facturas (seed reproducible).
- ⬜ Harness de evaluación con métricas reales (éxito, locators, cobertura, flakiness, reparación, latencia,
  tokens) y separación estricta entre expectations y conocimiento del agente.
- ⬜ Generalización: Twenty CRM, OpenProject, Nextcloud, Grafana (sesiones de evaluación documentadas).

**Criterio:** informe de benchmark con métricas medidas (no estimadas) por aplicación y fase del framework.

---

## Definición de terminado (global)

- Tests del framework en verde (`pnpm test`), typecheck limpio (`pnpm typecheck`), build limpio (`pnpm build`).
- Documentación actualizada en la misma fase (ARCHITECTURE/ROADMAP/ADR cuando hay decisión).
- Sin mocks de funcionalidad implementada en la UI; sin lógica específica de ERPNext en core.
- Criterios de aceptación de la fase ejecutados y evidenciados (salidas de comandos/logs).