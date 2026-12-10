# Guía de usuario — SentinelQA

SentinelQA es una plataforma de QA automation asistida por IA con **ejecución determinista**: Playwright es
el motor de ejecución de los tests y la capa de IA (descubrimiento, diseño, generación, diagnóstico,
mantenimiento) nunca interviene en la ejecución. Esta guía describe el flujo completo de trabajo de punta a
punta.

> Requisitos: Node.js >= 22.5, pnpm >= 9. Ver [README](../README.md) para inicio rápido.

## Principio rector

La **Test IR** (documento declarativo de test) es la fuente de verdad. La IA descubre, diseña, genera,
diagnostica y mantiene; pero un compilador determinista transforma la IR en un proyecto Playwright
autónomo que se ejecuta con `npx playwright test`, sin depender de la plataforma ni de ningún modelo de IA.

Las aserciones llevan **procedencia** (`observed` / `inferred` / `documented` / `approved`): lo observado o
inferido NO es una expectativa aprobada. El sistema nunca debilita aserciones ni modifica resultados
esperados para hacer pasar un test.

## Flujo completo

### 1. Proyecto (Projects)

Crea un proyecto apuntando a la aplicación bajo prueba. Configura entornos, credenciales de testing y el
proveedor de IA. Todo lo demás vive dentro de un proyecto.

### 2. Exploración (Explorer)

Lanza un job de exploración contra la URL de la aplicación. El explorador recorre la app con un navegador
real y persiste en el **Knowledge Graph** páginas, estados, componentes, formularios, endpoints, reglas y
elementos. La deduplicación y el churn se controlan por fingerprints.

**Exploración autenticada:** la mayoría de las apps reales viven detrás de un login. Para explorar más allá
de la superficie pública:

1. **Guarda credenciales de testing** del proyecto (API `POST /api/projects/:id/credentials` o el formulario
   de la sección Explorer): nombre, usuario/email y secreto. El secreto se cifra **AES-256-GCM en reposo**
   (clave maestra: variable `SENTINELQA_MASTER_KEY` o archivo `master.key` generado en el data dir). Las
   respuestas API nunca incluyen el secreto.
2. **Lanza la exploración seleccionando la credencial** (dropdown "Credentials"). El job recibe solo el
   `credentialId`; el servidor descifra el secreto en memoria y lo entrega al explorador.
3. Si la página inicial tiene un formulario de login (campo `type=password`), el explorador **inicia sesión
   de forma determinista** (rellena usuario/email + password con locators estrictos y verificados, envía el
   formulario) y **continúa la exploración ya autenticado**: descubre dashboard, perfil y todo lo que exige
   sesión. Si la sesión ya está activa o el login no cambia el estado, la exploración continúa sin fallar.

**Garantías de seguridad:** el secreto nunca aparece en los parámetros persistidos del job, en los eventos,
las trazas (`trace.jsonl`), los logs ni los nodos del Knowledge Graph. El login se intenta una sola vez y
solo en el estado inicial; sin candidatos de locator únicos no se actúa (política estricta). El resultado
del job reporta `login: { attempted, succeeded, reason? }`.

### 3. Grabación opcional (Recorder)

Si prefieres capturar una interacción real: graba mientras navegas manualmente. El recorder identifica
elementos semánticamente (estricta prioridad: `testid` > `role` > `label` > `id` > `attribute` > `css`),
convierte la grabación en Test IR y la persiste como test `draft` con aserciones `observed`.

### 4. Requisitos y casos (Requirements / Test Cases / Designer)

Ingresa requisitos (historias, acceptance criteria). El **Designer** genera casos de prueba mediante
técnicas formales (partición de equivalencia, análisis de valor límite, etc.) y opcionalmente IA. Los casos
nacen `pending`: un QA los revisa (procedencia, prioridad, riesgo) y los **aprueba**. Lo generado ≠ aprobado.

### 5. Build (Builder)

El job de build interpreta los casos aprobados (IA opcional con fallback determinista), ensambla la Test IR,
la valida, la persiste como `draft`, la compila a un proyecto Playwright y la ejecuta. Bounded correction
sólo de timing (timeouts); una regresión funcional se reporta, nunca se "repara".

### 6. Suite y ejecución (Tests / Dashboard)

Revisa los tests (pasos, aserciones con procedencia), añade aserciones explícitas (`approved`) y aprueba.
El **Dashboard** agrega el estado real: cobertura de requisitos, ejecuciones recientes, fallos, flakiness,
propuestas de mantenimiento pendientes y actividad de IA.

### 7. Fallo y mantenimiento (Maintenance)

Cuando un test falla, el job de mantenimiento lo **diagnostica** en una categoría (locator changed,
functional regression, environment, authentication, test data, timing, flaky, requirement changed, unknown)
con evidencia y confianza. Para las categorías reparables (`locator_changed`, `timing`) genera una
**propuesta de reparación revisable** (original vs. candidato, confianza, tests afectados, validación).

El ciclo de vida de una propuesta: `proposed` → `approved`/`rejected` → `applied` → `reverted`. Aplicar una
propuesta de locator actualiza los candidatos del Element Registry (nunca la IR ni las aserciones); revertir
restaura el estado original. Un fallo funcional **nunca** se repara tocando aserciones.

### 8. Calidad e informe (Quality)

El job de calidad produce un **informe real por suite** (ejecutado, no inventado): validación de esquema /
estática / locators, detección de sleeps / aserciones débiles / duplicados / pasos innecesarios, ejecución
repetida (flakiness), aislamiento, cobertura (observada vs. estimada, separadas) y mutation testing por
alteraciones controladas.

### 9. Exportación (Tests → Export)

Exporta los tests como código Playwright nativo (bundle con IR + fuente generada + Element Registry +
flows). El proyecto compilado es autónomo y se ejecuta con `npx playwright test`, fuera de la plataforma.

## Grounding visual

Para regiones sin alternativa DOM (p. ej. un canvas de firma), el grounding visual normaliza la respuesta de
cualquier modelo de visión a coordenadas, las reconcilia con el DOM (DPR/viewport/scroll/iframes/escalado) y
marca el test como `visual-dependent`. La interacción por coordenadas sólo se permite con una excepción
explícita; cuando existe un locator estable, se prefiere DOM.

## Comandos de verificación

```bash
pnpm test                     # tests unitarios/de integración
pnpm build                    # compilación de todos los paquetes
pnpm acceptance:phaseN        # aceptación de cada fase (N=1..9)
pnpm benchmark:performance    # rendimiento de suite vs. Playwright manual equivalente
SENTINELQA_E2E=1 pnpm vitest run packages/browser packages/explorer packages/server packages/recorder packages/visual apps/web
```

## reference-app

`apps/reference-app` es una app de desarrollo (login, dashboard de clientes, perfil con canvas de firma)
usada como objetivo de los scripts de aceptación y el benchmark. Sus defectos intencionados están
documentados en `KNOWN_ISSUES.md` y nunca se exponen a contextos de IA.
