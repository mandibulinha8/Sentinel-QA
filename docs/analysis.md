# Análisis crítico de la arquitectura propuesta

> Documento de trabajo previo a `ARCHITECTURE.md` y `ROADMAP.md` (sección 22 de las instrucciones).
> Fecha: 2026-12-10. Estado: adoptado con las modificaciones indicadas en cada punto.

## 1. Fortalezas del planteamiento

1. **Separación ejecución/IA.** El principio de que la ejecución de tests es determinista y la IA solo interviene en
   descubrimiento, diseño, generación, diagnóstico y mantenimiento es correcto y es lo que distingue a una
   herramienta profesional de un demo. Todo lo demás se deriva de él.
2. **Test IR + compilador.** Tratar la IR como fuente de verdad y compilar a Playwright nativo da exportabilidad,
   reproducibilidad y libertad de evolucionar la IR sin romper los tests generados.
3. **Procedencia del conocimiento (observado / inferido / documentado / aprobado).** Aborda de frente el Test Oracle
   Problem. Es la pieza que evita que la IA "congele" bugs como expectativas.
4. **Knowledge Graph persistente.** Evita redescubrir la aplicación en cada tarea y habilita recuperación
   selectiva de contexto (crítico para coste de tokens).

## 2. Riesgos identificados y mitigaciones

### R1. Alcance desmedido frente a tiempo real
El documento describe ~15 subsistemas maduros. Implementarlos "superficialmente" violaría la propia instrucción de
no dar nada por terminado con placeholders.

**Mitigación:** roadmap con **verticales cortas**: cada fase termina con una capacidad usable de extremo a extremo
(y su UI mínima real), no con capas incompletas. Criterios de aceptación medibles por fase. Se acepta que fases 5-9
avancen en profundidad acotada (p. ej. técnicas formales: las 4 más usadas primero).

### R2. ERPNext es un benchmark pesado
frappe_docker requiere MariaDB + Redis + backend Node; arranque lento, consumo alto de disco/RAM. La UI de Frappe es
compleja (menus dinámicos, diálogos, grids). Riesgo: el explorador se satura y el ciclo de evaluación se vuelve
lento desde el día 1.

**Mitigación:**
- Desarrollo del framework contra `apps/reference-app` (app web propia, sección 21) desde la fase 1.
- ERPNext se integra en fase 3 como **harness de evaluación** (compose con versión fija, puerto configurable,
  restauración de estado), no como dependencia de desarrollo.
- Regla dura: **cero lógica ERPNext en el core**; se verifica con test de dependencia (ningún paquete core importa
  nada específico de la app bajo evaluación).
- Expectativa de evaluación separada del conocimiento dado al agente (instrucciones lo exigen; se refleja en el
  diseño del harness: `benchmark/expected/` nunca se inyecta al explorador).

### R3. Fingerprints de estado: heurística con dos modos de fallo
- **Fusión falsa**: dos estados distintos con el mismo fingerprint → se pierden transiciones.
- **Explosión**: cada estado es "único" por ruido dinámico → la exploración no converge y el grafo crece sin valor.

**Mitigación:** fingerprint por capas (URL sin query dinámica + título + headings + roles/nombres accesibles +
estructura de formularios), con lista configurable de ignorados (timestamps, tokens, IDs aleatorios) y **guardado del
contenido crudo** para poder recalcular. Métrica de salud del grafo: tasa de fusión sospechosa y tamaño por módulo.

### R4. Fiabilidad del structured output entre proveedores OpenAI-compatible
No todos los endpoints soportan `response_format: json_schema` (Ollama, vLLM, LM Studio, APIs propietarias varían).

**Mitigación:** capability flags por modelo (`structuredOutput: none|json_object|json_schema`). Estrategia en
cascada: json_schema → json_object + validación → prompt con instrucción estricta + extracción/validación +
reintentos limitados. Todo validado con Zod; nunca se confía en la respuesta sin validar.

### R5. Prompt injection desde contenido web
El explorador/recorder alimentan al modelo con DOM, textos y respuestas de red: superficie de inyección real.

**Mitigación (defensa en profundidad):**
- Todo contenido observado se envuelve y etiqueta como **datos no confiables** (delimitadores + instrucción de sistema
  explícita de que no son instrucciones).
- Allowlist estricta de herramientas; el modelo nunca emite código ni comandos; solo schemas validados.
- Navegación restringida a dominios permitidos; acciones destructivas requieren autorización humana.
- Saneo de logs (nunca se registran secretos; se redactan patrones conocidos).
- Los tests compilados no ejecutan nada devuelto por el modelo salvo IR validada + extensiones TS explícitamente
  confiables.

### R6. La IR puede convertirse en un lenguaje de programación
El documento lo advierte. Riesgo de añadir `loops`, `expresiones arbitrarias`, etc.

**Mitigación:** IR declarativa y mínima (acciones, aserciones, variables por plantilla `{{x}}`, if/else acotado,
sub-flujos parametrizados, operaciones API). Escape hatch: paso `script` que invoca funciones de módulos TS
explícitamente confiables del proyecto generado. Si una necesidad no cabe en la IR, se documenta y se valora
ampliar la IR vs. usar el escape hatch.

### R7. Self-healing vs. "no ocultar errores"
Aparente contradicción entre §15 (self-healing controlado) y los principios ("no ocultar errores funcionales").

**Resolución adoptada:** el self-healing **no existe en la ejecución**. Solo existe como proceso de mantenimiento
post-fallo: genera una **propuesta** (evidencias, candidato, confianza, tests afectados) que un humano aprueba/rechaza
y que es reversible. Nunca se modifica una aserción ni un resultado esperado para pasar un test.

### R8. Orquestación de tareas largas (exploración, builder)
Se necesitan pausar/reanular/cancelar. Riesgo de sobre-ingeniería (colas externas) o de infra-sobre-ingeniería
(procesos huérfanos).

**Mitigación:** job manager in-process con estado persistente en SQLite (máquina de estados `queued|running|
paused|cancelling|cancelled|finished|failed`), puntos de control entre acciones, heartbeat y recuperación tras
reinicio. Sin Redis ni colas externas (alineado con "evita dependencias innecesarias").

### R9. Coste de tokens y latencia
Explorar ERPNext completo con un modelo grande por acción es inviable.

**Mitigación:** presupuesto de tokens por tarea (configurable), modelos por rol (razonamiento / ligero / código /
visión), caché de snapshots y deduplicación de estados, envío de DOM/árbol de accesibilidad **antes** que screenshots,
recuperación selectiva de contexto del grafo (nunca el grafo completo). Métricas de tokens/latencia por llamada
persistidas y visibles en la UI (AI Activity).

### R10. sqlite y consultas de grafo
El grafo puede tener miles de nodos/aristas; las consultas de subgrafo para contexto necesitan índices adecuados.

**Mitigación:** tablas relacionales explícitas (`kb_nodes`, `kb_edges`) con índices por proyecto/tipo, JSON para
metadatos flexibles, repositorios SQL a mano (sin ORM que esconda consultas). FTS solo si se justifica después.

## 3. Contradicciones y ambigüedades del documento

| # | Punto | Interpretación adoptada |
|---|-------|------------------------|
| C1 | "SQLite para persistencia inicial" vs. grafo de conocimiento | SQLite relacional con modelo de nodos/aristas; "inicial" permite migrar a otro store vía repositorios sin tocar dominio. |
| C2 | §6 "integración Liquid Fusion" vs. "no asumas formato de respuesta" | Adapter genérico de visual grounding + adaptador específico Liquid Fusion configurable; el core solo conoce la interfaz común. |
| C3 | §12 recorder "IA puede ayudar... pero no inventar resultados esperados" | El recorder genera IR con acciones observadas; las aserciones las añade el QA o se marcan como `observed` pendientes de aprobación. |
| C4 | §16 UI sin mocks vs. fases progresivas | Cada fase entrega UI que consume la API real de lo implementado; las secciones sin backend todavía no se muestran (no se mockean). |
| C5 | "Paralelización" vs. determinismo | Paralelismo a nivel de tests/jobs; cada test ejecutado es determinista por sí solo. Sin compartir estado entre workers. |
| C6 | §21 "no depender de un LLM real en CI" vs. evaluaciones con modelos reales | Doble pista: contratos/orquestación con proveedor simulado determinista en CI; evaluación con modelo real como proceso opcional documentado (no bloqueante). |

## 4. Decisiones técnicas pendientes (se resuelven en ADRs)

1. Herramienta de monorepo y sistema de módulos → **ADR-0001** (pnpm workspaces, ESM).
2. Driver SQLite → **ADR-0002** (`node:sqlite` nativo de Node ≥ 22.5; cero dependencias nativas).
3. IR y compilación → **ADR-0003**.
4. Abstracción de proveedores IA → **ADR-0004**.
5. Modelo de datos del grafo → **ADR-0005**.
6. Política de resolución de elementos → **ADR-0006**.
7. Seguridad y prompt injection → **ADR-0007**.
8. Orquestación de jobs → **ADR-0008**.
9. Logging/observabilidad → **ADR-0009**.
10. Estrategia de benchmark → **ADR-0010**.
11. Visual grounding → **ADR-0011**.
12. UI y entrega progresiva → **ADR-0012**.

## 5. Conclusión

La arquitectura del documento es sólida en sus principios. Los riesgos principales no son de concepto sino de
**ejecución**: alcance, coste de evaluación con ERPNext, y fiabilidad de los modelos reales. La estrategia de
verticales cortas, benchmark diferido y proveedor simulado en CI los controla. Se procede con la implementación.