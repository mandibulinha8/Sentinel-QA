# Known intentional issues — reference-app

⚠️ Este documento describe defectos **intencionados** de la app de referencia, para
verificar que el framework los detecta. **Nunca** debe incluirse en el contexto de
los modelos IA durante descubrimiento/exploración/evaluación (contaminación del
benchmark — ver ADR-0010).

## Bugs plantados

| ID | Descripción | Fase de detección esperada |
|----|-------------|---------------------------|
| BUG-001 | La comprobación de email duplicado al crear/editar clientes es **case-sensitive**, aunque los emails se almacenan en minúsculas. `Nuevo@Example.com` y `nuevo@example.com` se consideran distintos → se crean duplicados. | Fase 5+ (diseño con reglas), Fase 6 (builder detecta regresión), Fase 8 (mutation/quality) |

## Mecánica

- Los bugs se documentan aquí y se introducen con commits etiquetados.
- Cada bug nuevo añade su fila a esta tabla y, cuando aplique, un caso de prueba
  de regresión en la suite del framework (no en la app).