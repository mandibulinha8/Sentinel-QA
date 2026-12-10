# ADR-0002 — Persistencia con `node:sqlite` nativo

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
Las instrucciones piden SQLite para persistencia inicial y evitar dependencias innecesarias. Las opciones en
Node.js son: `better-sqlite3` (nativo compilado), `node:sqlite` (built-in desde Node 22.5, sin flag desde 22.5,
estable en 24+), o librerías ORM sobre alguna de las anteriores.

## Decisión
Usar **`node:sqlite` (`DatabaseSync`)** directamente, con una capa de repositorios SQL explícitos en
`@sentinelqa/db`:
- Cero dependencias nativas (instala en cualquier plataforma sin compilador; crítico en Windows).
- API síncrona y simple, suficiente para el volumen (KB de miles de nodos, resultados de runs).
- Migraciones SQL numeradas aplicadas en orden, registradas en `schema_migrations`, idempotentes.
- Sin ORM: consultas SQL a mano tipadas; el dominio no conoce el driver (repositorios son la frontera).
- WAL mode para concurrencia lectura/escritura; una conexión por proceso con acceso serializado vía repos.

## Alternativas consideradas
- `better-sqlite3`: API equivalente pero requiere prebuilds/binarios por plataforma+versión de Node; riesgo de
  fricción en CI/Windows/Node nuevo. Descartado.
- Drizzle/Prisma/Kysely: abstracción adicional sin beneficio real a este tamaño; Kysely sería viable si el SQL
  a mano creara problemas (se reconsidera). Prisma añade engine nativo: descartado.
- Postgres/SQLite vía servidor: fuera de scope ("persistencia inicial", sin microservicios).

## Consecuencias
- Requisito: Node ≥ 22.5 (entorno: 26.x ✓).
- `JSON1` disponible para consultas sobre columnas JSON si se necesita (índices virtuales si acaso).
- Si el volumen crece (benchmark ERPNext grande), la frontera de repositorios permite migrar a otro store sin
  tocar dominio ("inicial" en las instrucciones lo anticipa).