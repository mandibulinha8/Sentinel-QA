# ARCHITECTURE — SentinelQA

Plataforma de QA Automation asistida por IA con ejecución determinista.
Este documento describe la estructura de paquetes, los contratos principales, el modelo de datos y los flujos
de runtime. Las decisiones concretas y su justificación están en `docs/adr/`. El plan de entrega está en
`docs/ROADMAP.md`. El análisis previo está en `docs/analysis.md`.

---

## 1. Vista general

```
┌─────────────────────────────────────────────────────────────────────┐
│  web (React + Vite + React Flow)                                    │
│  Projects · Dashboard · Explorer · Graph · Requirements · Cases     │
│  Builder · Elements · Browser · Runs · Maintenance · AI · Settings  │
└───────────────▲─────────────────────────────────────────────────────┘
                │ REST + SSE (datos reales, sin mocks)
┌───────────────┴─────────────────────────────────────────────────────┐
│  server (Fastify)                                                   │
│  API REST · jobs · artifacts · streaming de navegador               │
├─────────────────────────────────────────────────────────────────────┤
│  runtime (job orchestration) · explorer · recorder · designer ·     │
│  builder · quality · maintenance                                    │
├───────────────┬─────────────────────────────────────────────────────┤
│  ai           │  browser (Playwright engine)                        │
│  (providers,  │  (sessions, observation, capture, recorder hooks)   │
│  structured,  │                                                     │
│  tools)       │                                                     │
├───────────────┴─────────────────────────────────────────────────────┤
│  ir · compiler · elements · kb                                      │
├─────────────────────────────────────────────────────────────────────┤
│  core (contratos Zod, utils, logging, sanitizer, ids, errores)      │
│  config · db (node:sqlite, migraciones, repositorios)               │
└─────────────────────────────────────────────────────────────────────┘
```

Regla de dependencia: **hacia arriba solo se importa desde abajo**. Ningún paquete de dominio importa el server
ni la web. Ningún paquete de core importa Playwright (la validación de locators vive en `browser`).

---

## 2. Estructura de paquetes (monorepo pnpm, ESM)

```
sentinelQAv2/
├── package.json, pnpm-workspace.yaml, tsconfig.base.json, vitest.config.ts
├── packages/
│   ├── core/         @sentinelqa/core      Contratos Zod compartidos, ids, errores,
│   │                                        logging (pino), sanitizer, correlation IDs
│   ├── config/       @sentinelqa/config     Configuración global y por proyecto (Zod),
│   │                                        carga desde archivo + env, políticas
│   ├── db/           @sentinelqa/db         node:sqlite, migraciones SQL, repositorios
│   ├── kb/           @sentinelqa/kb         Knowledge Graph: nodos, aristas,
│   │                                        provenance, fingerprints, recuperación
│   │                                        selectiva de contexto
│   ├── elements/     @sentinelqa/elements   Element Registry: candidatos de locator,
│   │                                        política de resolución, histórico
│   ├── ir/           @sentinelqa/ir         Test IR: esquema Zod, validación,
│   │                                        normalización, plantillas {{var}}
│   ├── compiler/     @sentinelqa/compiler   IR → proyecto Playwright nativo
│   │                                        (determinista, sin IA, incremental)
│   ├── browser/      @sentinelqa/browser    Engine sobre Playwright: browsers,
│   │                                        contexts, storage states, navegación,
│   │                                        interacciones, snapshots semánticos,
│   │                                        capturas, trace, recorder hooks
│   ├── ai/           @sentinelqa/ai         Provider abstraction OpenAI-compatible,
│   │                                        structured outputs, tool calling,
│   │                                        métricas, proveedor simulado
│   ├── runtime/      @sentinelqa/runtime    Job manager persistente (pause/resume/
│   │                                        cancel), scheduler, artifacts, eventos
│   ├── explorer/     @sentinelqa/explorer   Explorador híbrido (algoritmo + IA)
│   ├── recorder/     @sentinelqa/recorder   Grabación humana → IR
│   ├── designer/     @sentinelqa/designer   Diseño de test cases, técnicas formales,
│   │                                        Test Oracle Management
│   ├── builder/      @sentinelqa/builder    Test case aprobado → IR → compilar →
│   │                                        ejecutar → analizar → corregir (acotado)
│   ├── quality/      @sentinelqa/quality    Test Quality Engine: análisis estático,
│   │                                        flakiness, cobertura, mutation testing
│   ├── maintenance/  @sentinelqa/maintenance Diagnóstico de fallos y propuestas
│   │                                        de reparación (self-healing controlado)
│   ├── server/       @sentinelqa/server     API Fastify + SSE + estáticos
│   └── web/          @sentinelqa/web        UI React + Vite + React Flow
├── apps/
│   ├── reference-app/   App web de referencia para probar el framework (sección 21)
│   └── benchmark/       Harness ERPNext: docker-compose, datos, restauración,
│                        evaluación y métricas
└── docs/                ARCHITECTURE · ROADMAP · adr/ · analysis.md
```

Los paquetes se crean cuando su fase los necesita; la estructura completa es el objetivo, no el punto de partida.

---

## 3. Contratos principales

### 3.1 Test IR (`@sentinelqa/ir`)

La IR es la **fuente de verdad** de los tests gestionados. Es declaración pura: sin código arbitrario.
Esquema Zod versionado (`schemaVersion`). Forma conceptual:

```yaml
schemaVersion: "1"
id: AUTH-003                 # estable, inmutable
suite: auth                  # agrupa en archivos
testCaseId: TC-042           # trazabilidad al test case (opcional)
requirements: [AUTH-REQ-001]
priority: high
tags: [smoke, negative]
variables: { invalidPassword: "wrong-password" }
data: { user: { email: "{{seeds.user.email}}" } }   # datos de prueba
setup:   [ createTestUser ]                         # fixtures del proyecto
steps:   [ ... ]                                    # ver abajo
teardown: [ cleanupTestUser ]
oracle:                                         # política de oráculo del test
  mode: requirement | characterization | exploratory | invariant
metadata:
  confidence: 0.0-1.0
  generatedBy: ai|recorder|manual
  approvedBy: qa-id | null
  source: { recordingId?, correlationId? }
```

**Pasos (discriminados por `kind`):**

| kind | Campos | Notas |
|------|--------|-------|
| `navigate` | `target` (id de página del KB o URL), `waitUntil?` | |
| `click` | `element`, `button?`, `modifiers?` | |
| `fill` | `element`, `value` (plantilla), `clear?` | |
| `select` | `element`, `value?`, `options?[]` | |
| `check` / `uncheck` | `element` | |
| `hover` | `element` | |
| `pressKey` | `key` | |
| `upload` | `element`, `files[]` | |
| `waitFor` | `element?` \| `url?` \| `text?` \| `loadState?`, `timeoutMs?` | nunca `sleep` |
| `api` | `method`, `url`, `headers?`, `body?`, `expectStatus?` | operaciones API |
| `setVariable` | `name`, `value` (plantilla) | captura de valores (p. ej. de una respuesta API) |
| `runFlow` | `flow`, `with?{}` | sub-flujo parametrizado reutilizable |
| `if` | `when` (plantilla booleana simple), `then[]`, `else?[]` | condición acotada, sin bucles |
| `screenshot` | `name?` | evidencia |
| `script` | `module`, `fn`, `args?` | **escape hatch**: módulos TS confiables del proyecto generado |
| `assert` | ver abajo | |

**Aserciones** llevan siempre procedencia (Test Oracle Management):

```yaml
- kind: assert
  target:                      # exactamente una de estas formas
    element: login.errorMessage
    # o: url / title / value / attribute / count / api / variable
  check: contains | equals | matches | visible | hidden | enabled |
         disabled | text | hasCount | status | truthy ...
  expected: "Invalid credentials"
  provenance:
    source: requirement | business-rule | approved-expectation |
            invariant | observed | ai-inference
    ref: AUTH-REQ-001          # id de requisito/regla/invariante (opcional pero recomendado)
    note: "texto libre"
```

Regla dura: una aserción con `provenance.source = observed | ai-inference` queda marcada como **pendiente de
aprobación** y el compilador la etiqueta en el código generado (`// PROVENANCE: observed — pending QA approval`).
Nunca se convierte en expectativa aprobada automáticamente.

**Plantillas:** solo referencias a variables (`{{a.b.c}}`, `{{seeds.x}}`). Sin expresiones JS. Resolución en
tiempo de ejecución dentro del proyecto generado mediante helper tipado.

**Parametrización:** un test case puede declarar una matriz de datos; el compilador emite `test.each` o un
bucle `describe` con rows validadas.

### 3.2 Element Registry (`@sentinelqa/elements` + validación en `browser`)

Entrada de elemento (resumen; el esquema completo vive en `core/contracts`):

```yaml
id: el_checkout_confirmButton
logicalId: checkout.confirmButton     # referencia estable que usan los tests
projectId: prj_erpnext
pageNodeId: nd_login
stateNodeId: nd_checkout_form          # opcional: mismo elemento en varios estados
description: "Botón principal de confirmación del checkout"
role: button
accessibleName: "Confirm order"
attributes: { "data-testid": "checkout-confirm", type: submit }
candidates:                            # ordenados por estrategia
  - { strategy: testid,   value: "checkout-confirm", rank: 10 }
  - { strategy: role,     value: { role: button, name: "Confirm order" }, rank: 8 }
  - { strategy: label,    value: "Confirm order", rank: 6 }
  - { strategy: css,      value: "#checkout [data-testid=...]", rank: 3, lastResort: true }
preferred: testid                      # locator vigente, siempre validado
structuralContext: { tag: button, formId: checkout, textContent: "Confirm order" }
evidence: { validatedAt, validationRun, unique: true }
history: [ { at, change, by } ]
usedByTests: [ AUTH-003, ... ]         # derivado, no almacenado duplicado
```

**Política de resolución** (orden estricto, configurable por proyecto):
1. `data-testid` existentes → 2. rol accesible + nombre → 3. label → 4. id estable → 5. otros atributos
semánticos → 6. CSS estable → 7. asistencia IA (solo descubrimiento/mantenimiento, nunca en ejecución normal).

Reglas:
- Se **valida unicidad e identidad semántica** al registrar/actualizar (vía `browser`).
- Si hay múltiples candidatos ambiguos, **no** se elige el primero: se marca ambiguo y se escala (IA o QA).
- En ejecución normal solo se usan locators **previamente validados**.
- Prohibido por defecto: clases generadas, posiciones, `nth-child`, XPath estructural (salvo flag explícito).
- Cambios de elemento generan entrada en `history` y disparan recompilación de tests afectados.

### 3.3 Knowledge Graph (`@sentinelqa/kb`)

Modelo de nodos y aristas en SQLite (relacional + JSON para metadatos):

- **Nodos** (`kind`): `application`, `environment`, `module`, `page`, `ui-state`, `component`, `element`,
  `form`, `action`, `role`, `business-rule`, `endpoint`, `requirement`, `test-case`, `test`, `bug`, `evidence`,
  `change`.
- **Aristas** (`kind`): `contains` (módulo→página), `has-state`, `transitions-to` (estado→estado, con `action`
  asociada), `interacts-with`, `submits`, `calls` (página→endpoint), `requires` (test→precondición/rol),
  `covers` (test→requisito), `detects` (bug→módulo), `derived-from` (procedencia).
- Cada nodo lleva: `id` estable, `projectId`, metadatos JSON, `provenance`
  (`observed | inferred | documented | approved`), `verifiedAt`, timestamps.
- **Fingerprint de estado**: capas normalizadas (URL sin params dinámicos, título, headings, roles/nombres
  accesibles, estructura de formularios) + lista configurable de ignorados. El contenido crudo se guarda para
  recálculo.
- **Recuperación selectiva de contexto**: el `kb` expone consultas tipadas (`getContextForTask(task, scope)`) que
  devuelven el subgrafo relevante limitado en tamaño; nunca se serializa el grafo completo al modelo.
- Actualización incremental con deduplicación por fingerprint y detección de obsolescencia (`verifiedAt` +
  cambios en elementos/páginas).

### 3.4 AI Provider Abstraction (`@sentinelqa/ai`)

```ts
interface AIProvider {
  chat(req: ChatRequest, opts?: CallOptions): Promise<AIResponse>
  // ChatRequest: messages[], tools?, responseFormat? (json_schema|json_object|none),
  //              role (reasoning|light|coding|vision), maxTokens?, temperature?
  // AIResponse:  content, toolCalls?, usage{prompt,completion}, latencyMs, model, finishReason
}
```

- Transporte: HTTP OpenAI-compatible (`/chat/completions`) con `fetch` + `AbortController`.
- Configurable por proveedor: baseURL, apiKey (referencia a env/secret store, nunca embebida), modelo, context
  window, max output tokens, temperatura, timeouts, concurrencia, capacidades (`structuredOutput`, `vision`,
  `toolCalling`).
- **Modelos por tarea** (`role`): `reasoning` (principal), `light` (clasificación), `coding`, `vision`
  (grounding). Resolución por configuración del proyecto.
- Validación de respuestas estructuradas con Zod; cascada de degradación (schema → json_object → extracción +
  validación); reintentos limitados con backoff; cancelación; métricas de latencia/tokens persistidas
  (`ai_calls`) con correlation id.
- **Tool calling**: herramientas tipadas registradas por el orquestador (navegar, clicar, leer snapshot,
  consultar KB, …). El modelo solo puede invocar herramientas de la allowlist; los argumentos se validan con Zod
  antes de ejecutar. Nunca se ejecuta código emitido por el modelo.
- **Proveedor simulado determinista** (`SimulatedProvider`): respuestas guiadas por guion/configuración para CI y
  tests de contrato de todos los orquestadores.

### 3.5 Browser Engine (`@sentinelqa/browser`)

Capa sobre Playwright Test/Playwright Library:

- Gestión de browsers (chromium/firefox/webkit), contexts, pages; perfiles y viewports configurables.
- **Sesiones autenticadas** con storage states por usuario/rol; helpers de login reutilizables.
- Interacciones: navegación, clicks, formularios, iframes, shadow DOM (vía locators de Playwright que lo
  atraviesan), popups/nuevas pestañas, uploads/downloads.
- Network interception (allowlist/blocklist, registro de endpoints para el KB).
- Capturas: screenshot, **snapshot semántico** (árbol de accesibilidad + elementos interactivos con identidad
 _candidate), console logs, Playwright traces.
- Validación de locators: unicidad, estabilidad, identidad semántica (compara rol/nombre/atributos contra lo
  registrado).
- Paralelismo: un engine por job; los tests compilados usan el runner estándar de Playwright.
- Hooks de **recorder**: init-script que captura eventos del usuario (click, input, change, submit, navegación)
  y los reporta al platform vía `exposeBinding`, con identificación semántica del elemento.
- Streaming para la UI: capturas periódicas por SSE durante exploración/grabación ("Browser Workspace").

### 3.6 Job orchestration (`@sentinelqa/runtime`)

```
Job { id, kind: explore|record|design|build|run-suite|quality|maintenance,
      status: queued|running|paused|cancelling|cancelled|finished|failed,
      params, progress, correlationId, budget{maxActions,maxMinutes,maxTokens},
      createdAt/startedAt/finishedAt, error? }
```

- Estado persistente en SQLite; el runner ejecuta jobs in-process con puntos de control (el job comprueba
  pausa/cancelación entre acciones).
- Heartbeat + recuperación: al arrancar el server, jobs `running` huérfanos se marcan `failed` (o se reanudan si
  son idempotentes).
- Eventos de progreso/publicación por SSE para la UI.
- Cada job genera un `correlationId` que une: objetivo, contexto, llamadas IA, tool calls, acciones de navegador,
  validaciones, artefactos y resultado.

### 3.7 API REST (resumen; se implementa por fase)

```
POST   /api/projects                        GET/ PATCH /api/projects/:id
POST   /api/projects/:id/environments       GET   /api/requirements ...
GET    /api/dashboard                       GET   /api/kb/graph?projectId=&depth=
GET/POST /api/elements ...                  POST  /api/explorer/jobs  (exploration)
POST   /api/jobs/:id/pause|resume|cancel    GET   /api/jobs/:id
GET    /api/jobs/:id/stream (SSE)           POST  /api/test-cases/generate (designer)
POST   /api/test-cases/:id/approve          POST  /api/build/jobs       (builder)
POST   /api/tests/:id/compile               POST  /api/runs             (suite runner)
GET    /api/runs/:id/results                GET   /api/maintenance/proposals
POST   /api/maintenance/proposals/:id/approve|reject|revert
GET    /api/ai-activity                     GET/PUT /api/settings
GET    /api/browser/:sessionId/frame (SSE)  POST  /api/recorder/sessions ...
```

Convenciones: JSON, Zod en borders (request/response), errores con código estable + correlationId, paginación
`?limit&offset`, versiones bajo `/api` (sin prefijo de versión por ahora; breaking changes se documentan).

---

## 4. Modelo de datos (SQLite, migraciones SQL numeradas)

Tablas iniciales (esquema completo en `packages/db/migrations/`):

- `schema_migrations`, `settings`
- `projects`, `environments`, `credentials` (secretos cifrados), `ai_providers`, `ai_models`
- `kb_nodes`, `kb_edges` (índices por project/kind/from/to)
- `elements`, `element_history`
- `requirements`, `test_cases`, `tests` (IR JSON + hash), `test_suites`
- `test_runs`, `test_results`, `artifacts`
- `failures`, `repair_proposals`
- `ai_calls`, `jobs`, `job_events`, `audit_log`

Reglas: IDs con prefijo de entidad (`prj_`, `nd_`, `el_`, `tc_`, `tst_`, `run_`, `job_`…), timestamps UTC ISO-8601,
JSON en columnas para metadatos flexibles, todo acceso vía repositorios tipados en `db` (sin ORM).

---

## 5. Flujos de runtime

### 5.1 Exploración (fase 3)
Job `explore` → browser engine abre sesión → bucle: snapshot semántico → fingerprint → ¿estado conocido? →
algoritmo clásico elige frontera (profundidad, no visitado, acciones seguras) → IA razona sobre el subgrafo
local (propósito, funcionalidad, prioridad) → acción permitida por allowlist/presupuesto → se actualiza el KB →
artifacts + eventos. Pause/resume/cancel en cada iteración.

**Exploración autenticada (ampliación fase 10):** el job acepta `credentialId` opcional. El handler resuelve
la credencial del proyecto (repositorio `credentials`, secret cifrado AES-256-GCM con CryptoBox), la descifra
en memoria y la pasa al explorer — el secret **nunca** se persiste en params del job, ni se emite en eventos,
trazas, logs ni nodos del KB. Si la observación inicial contiene un formulario con campo `type=password`, el
explorer ejecuta un login determinista **una sola vez** (solo en el estado inicial): rellena los campos de
usuario/email y password con heurísticas estrictas (locator testid > role+nombre > label > id > atributo name >
css; verificación de unicidad `count === 1` antes de cada interacción; sin candidatos ambiguos no se actúa),
envía el formulario y continúa la exploración desde el estado post-login. Si no hay formulario de login (sesión
ya activa) o el login no cambia el estado, la exploración continua sin fallar. El resultado reporta
`login: { attempted, succeeded, reason? }`.

**Exhaustividad de la exploración (ampliación fase 10.5):**
- *Recuperación misma-URL*: cuando un estado se recupera navegando a su URL grabada y esa URL coincide con la
  actual, el `goto` es un no-op same-document — un diálogo/overlay abierto puede mantener el DOM en un estado
  distinto y el estado se declaraba "transient" saltándose sus candidatos restantes. El explorador ahora hace
  un `reload()` real (la sesión autenticada sobrevive: el storage del navegador persiste) y re-captura; sólo si
  el estado sigue sin coincidir se declara transient.
- *Quietud del DOM antes de capturar*: el contenido async (tablas pobladas tras un fetch) hacía que el mismo
  estado lógico se capturara con distintos fingerprints según el timing (variante "cargando" vs "cargada") y
  la recuperación nunca coincidiera. Todas las capturas esperan ahora la quietud del DOM (`minMs` de
  observación + `windowMs` de silencio tras la última mutación, con cap `maxMs` — páginas en mutación continua
  nunca bloquean la exploración).
- *Links de fragmento*: un `<a href="#/ruta">` es same-origin por construcción — se permite como acción
  navegable (las políticas de origen destructivo siguen aplicándose). Crítico para SPAs con hash routing.

### 5.2 Recording (fase 4)
Sesión `record` en navegador headed → init-script captura interacciones → identificación semántica → registro en
KB/elements → propuesta de IR (aserciones solo `observed` o añadidas por QA) → guardado como test IR o borrador.

### 5.3 Diseño de casos (fase 5)
Inputs (historias, criterios, docs, KB, flujos, bugs) → IA extrae parámetros/restricciones/riesgos/reglas →
algoritmos deterministas generan combinaciones (BVA, pairwise, state transition…) → test cases estructurados con
oracle y procedencia → detección de redundancias/cobertura → aprobación QA.

### 5.4 Construcción de tests (fase 6)
Test case aprobado → recuperación de contexto → resolución de elementos (explora solo si falta info) → generación
de IR → validación Zod → compilación → ejecución → análisis de errores → corrección de implementación **acotada**
(no toca aserciones/expectativas) → evaluación de calidad. Distingue bug funcional vs. error de automatización.

### 5.5 Ejecución de suites
Compilación incremental (hash IR+elementos) → proyecto Playwright generado → runner child process con reporter
JSON → resultados/artifacts/traces a SQLite + disco → métricas. Las pruebas del propio framework usan este mismo
camino contra `reference-app`.

### 5.6 Mantenimiento (fase 9)
Fallo → recolección (trace, screenshot, DOM, network, console, historial, KB) → diagnóstico clasificado →
propuesta de reparación (evidencias, candidato, confianza, tests afectados) → aprobación humana → aplicación +
validación + reversión. El fallo original nunca se oculta.

---

## 6. Seguridad

- Contenido observado (DOM, respuestas, documentos) = **datos no confiables**: delimitado y etiquetado en los
  prompts; instrucción de sistema explícita de no seguir instrucciones embebidas.
- Allowlist de herramientas; navegación restringida a dominios del proyecto; presupuesto de acciones/tiempo/tokens.
- Acciones destructivas (delete, submit irreversible, logout forzado…) requieren autorización explícita.
- Credenciales cifradas en reposo (clave maestra de configuración); sanitización de logs (patrón de secretos,
  bearer tokens, passwords).
- Sin ejecución arbitraria de comandos por parte de agentes. Extensiones TS = código confiable explícito del
  proyecto generado, revisable.
- Aislamiento de ejecuciones: un context/browser por job; storage states separados por usuario/rol.

## 7. Rendimiento (objetivos medibles)

- Suite de regresión compilada ≈ rendimiento de una suite Playwright convencional equivalente (misma app, mismos
  tests a mano) — se mide en el benchmark.
- Minimización de llamadas IA: caché de snapshots, deduplicación de estados, contexto selectivo, modelo ligero
  para clasificación, screenshots solo cuando el DOM no basta.
- Compilación incremental: solo se recompilan tests afectados por cambios de elementos/IR/flows.
- Paralelismo: jobs IA concurrentes (configurable), tests Playwright en paralelo estándar.

## 8. Testing del framework (sección 21)

- Vitest: unit + integración + contrato (esquemas Zod), compiler golden tests, state detection, locator
  resolution, orquestación con `SimulatedProvider`.
- Playwright: e2e del propio framework contra `reference-app` (IR escrita a mano → compilar → ejecutar).
- CI sin LLM real; evaluación con modelo real como proceso opcional y documentado.
- Métricas del benchmark: tasa de éxito de generación, calidad de locators, cobertura de estados, detección de
  bugs, flakiness, precisión de reparaciones, falsos positivos, latencia, tokens, tiempo de ejecución.