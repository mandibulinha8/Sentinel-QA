# ADR-0005 — Knowledge Graph relacional en SQLite con provenance y fingerprints por capas

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§4 exige un grafo persistente (aplicaciones, páginas, estados, elementos, formularios, reglas, endpoints, tests,
bugs…) con identificadores estables, procedencia, verificación y actualización incremental. §18 exige no enviar
el grafo completo al modelo.

## Decisión
- Grafos como **tablas relacionales** `kb_nodes` / `kb_edges` en SQLite (no grafo-native, no base vectorial):
  - `kb_nodes(id, kind, project_id, parent_id, name, url_pattern, fingerprint, metadata JSON, provenance,
    verified_at, created_at, updated_at)`.
  - `kb_edges(id, from_id, to_id, kind, metadata JSON, provenance, created_at)` con índices
    `(project, from)`, `(project, to)`, `(kind)`.
  - Metadatos flexibles en JSON; los campos consultados/frecuentes son columnas de primera clase.
- **Provenance** obligatoria en nodos y aristas: `observed | inferred | documented | approved`. Las transiciones
  de estado llevan la acción que las produce.
- **Fingerprints de estado por capas**: URL (query normalizada con ignorables configurables), título, headings,
  roles+names accesibles, estructura de formularios; hash estable. El contenido crudo se archiva en metadata para
  recalcular sin re-explorar. Lista de ignorables (timestamps, tokens, ids aleatorios) configurable por proyecto.
- **Recuperación selectiva**: `getContextForTask(task, scope)` devuelve subgrafo acotado (profundidad, límite de
  nodos/tokens) según tipo de tarea; el grafo completo nunca se serializa a un prompt.
- Deduplicación por (proyecto, kind, fingerprint) y detección de obsolescencia vía `verified_at` + invalidación
  por cambios de elementos/páginas.

## Alternativas consideradas
- Base de grafos dedicada (Neo4j): viola "sin dependencias externas innecesarias"; el volumen esperado cabe en
  SQLite con índices. Descartado.
- Document-store (JSON por aplicación): consultas de subgrafo y trazabilidad peor; deduplicación a mano.
- Base vectorial para recuperación de contexto: prohibida explícitamente en fase inicial (§1); el grafo tipado +
  filtros relacionales cubre la recuperación selectiva.

## Consecuencias
- Consultas de grafo vía SQL explícito en `@sentinelqa/kb`; el dominio no conoce el storage.
- Los fingerprints son heurísticos: se guardan crudos para auditoría y se monitoriza la tasa de fusión.
- Migración a otro store posible detrás de los repositorios si el benchmark lo exigiera.