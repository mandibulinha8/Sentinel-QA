# ADR-0006 — Element Registry: política de resolución estricta y validación obligatoria

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§5 exige identificadores lógicos estables (`checkout.confirmButton`), una política de resolución priorizada y la
prohibición de elegir el primer candidato ambiguo o usar selectores frágiles.

## Decisión
- Cada elemento tiene un `logicalId` único por proyecto; los tests/IR referencian **solo** el logicalId.
- El registro almacena **candidatos** de locator con estrategia y rank:
  `testid > role(+name) > label > id > atributos semánticos > css estable > (IA, solo mantenimiento)`.
- `preferred` es el locator vigente; en **ejecución normal solo se usan locators validados** (Playwright los
  ejecuta con auto-waiting nativo).
- **Validación** al registrar/actualizar (vía `browser`): unicidad (`count === 1`), identidad semántica
  (rol/nombre/atributos coinciden con lo registrado) y estabilidad (re-validación en mantenimiento).
- **Ambigüedad explícita**: si hay >1 candidato plausible sin diferencia semántica clara, el elemento se marca
  `ambiguous` y se escala (IA de descubrimiento o QA); nunca se elige el primero automáticamente.
- Prohibidos por defecto: clases generadas, posiciones, `nth-child`, XPath estructural (flag explícito para
  excepciones).
- Historial de cambios + evidencia de validación + tests que lo usan (derivado de la IR compilada).
- Cambio de elemento ⇒ invalida `preferred` ⇒ recompilación de tests afectados (ADR-0003).

## Alternativas consideradas
- Auto-healing en ejecución (fallback silencioso): prohibido por principios (§ "no ocultar errores"); el fallback
  inteligente solo existe en descubrimiento/mantenimiento con propuesta humana.
- Un solo locator por elemento: pierde la política priorizada y la migración gradual de selectores.

## Consecuencias
- Los tests son estables frente a cambios de DOM mientras el identificador semántico persista.
- La calidad del registro es responsabilidad de descubrimiento/recorder/mantenimiento, no de la ejecución.
- La validación requiere navegador: vive en `browser`; `elements` es Playwright-free (testeable unitariamente).