# ADR-0004 — Abstracción de proveedores IA con capabilities y proveedor simulado

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§2 exige soportar modelos locales y cloud vía endpoints OpenAI-compatible, con capacidades heterogéneas
(structured output, visión, tool calling) y modelos distintos por tarea. §21 exige que CI no dependa de un LLM
real.

## Decisión
- Interfaz única `AIProvider.chat()` sobre `fetch` + `AbortController` (timeouts, cancelación).
- **Configuración por proveedor**: baseURL, apiKey (referencia a env/secret store), modelos, context window,
  max output tokens, temperatura, timeouts, concurrencia.
- **Capabilities explícitas por modelo** (`structuredOutput: none|json_object|json_schema`, `vision`,
  `toolCalling`): el orquestador degrada la estrategia según capacidades, nunca asume.
- **Modelos por rol** (`reasoning`, `light`, `coding`, `vision`) resueltos por configuración de proyecto.
- **Cascada de structured output**: json_schema → json_object → extracción con prompt estricto; siempre
  validación Zod + reintentos limitados con backoff.
- **Tool calling**: solo herramientas de la allowlist registradas por el orquestador; argumentos validados con
  Zod antes de ejecutar. El modelo nunca emite código ni comandos.
- **`SimulatedProvider`** determinista (guiones declarativos) para tests de contrato y orquestación en CI;
  mismas interfaces, métricas y errores inyectables.
- Métricas persistidas por llamada (`ai_calls`): correlation id, tarea, proveedor, modelo, rol, tokens,
  latencia, estado, error.

## Alternativas consideradas
- SDK oficial `openai`: acopla a un proveedor y su versionado; un cliente HTTP propio sobre el contrato
  OpenAI-compatible es más portable (Ollama, vLLM, LM Studio, proxies). Descartado.
- LangChain/LlamaIndex "frameworks de agentes": las instrucciones (§1) piden evitar dependencias de frameworks
  de agentes. Descartado.
- Un solo modelo para todo: viola §2 y §18 (coste); los roles permiten usar modelos ligeros para clasificación.

## Consecuencias
- Cambiar de proveedor/modelo es configuración, no código.
- Los orquestadores se testean en CI sin red ni costes; la evaluación con modelo real es un proceso aparte
  documentado (no bloqueante).
- Las métricas reales alimentan la UI de AI Activity y la optimización de coste (§18).