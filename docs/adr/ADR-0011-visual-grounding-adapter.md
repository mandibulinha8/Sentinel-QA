# ADR-0011 — Visual grounding mediante adapter genérico + adaptador Liquid Fusion

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§6 pide integración desacoplada con modelos de grounding visual (inicialmente Liquid Fusion), sin asumir formato
de respuesta, con flujo screenshot→coordenadas→DOM→identidad semántica→locator→registro, y gestión correcta de
DPR/viewport/scroll/iframes/escalado.

## Decisión
- Interfaz genérica en core/contratos:
  `VisualGroundingProvider.ground(request: { image, description, viewport, context }): Promise<GroundingResult>`
  donde `GroundingResult = { boxes: Array<{ x, y, width?, height?, label?, confidence }> , normalized: boolean,
  raw? }` — coordenadas siempre normalizadas a un sistema de referencia explícito (`viewport-css` por defecto).
- **Adapters** por modelo (Liquid Fusion es el primero) que normalizan su formato concreto (puntos vs boxes,
  coordenadas normalizadas 0-1000 vs píxeles, formatos de respuesta texto/JSON) a la interfaz común. El adapter
  es configuración + código pequeño testeable con respuestas de ejemplo.
- Coordinación coordenada→DOM en `browser`: `elementFromPoint` en el frame correcto, teniendo en cuenta DPR,
  scroll, iframes (coordenadas relativas al frame) y escalado de la imagen enviada al modelo.
- después: identidad semántica del elemento DOM, generación y validación de locator estable, registro en el
  Element Registry con marca `visuallyGrounded` + evidencia (screenshot, coords, confianza).
- **La visión complementa al DOM**: se intenta primero resolución DOM; la visión se usa cuando no hay identidad
  DOM razonable (canvas, gráficos especiales) o para validar/descubrir. Interacciones por coordenadas solo en
  casos explícitos; esos tests se marcan `visual-dependent` y potencialmente menos reproducibles.

## Alternativas consideradas
- Acoplar Liquid Fusion directamente: viola "no asumas formato" y desacoplamiento; bloquearía cambiar de modelo.
- Sustituir DOM por visión: menos reproducible y más caro; contra §6 ("la visión debe complementar el DOM").

## Consecuencias
- Cambiar de modelo de grounding = nuevo adapter, cero cambios en explorer/builder.
- En CI se testea con un simulador determinista de coordenadas (bbox conocido en reference-app canvas).
- Los tests visual-dependent quedan etiquetados para que la calidad/flakiness los trate como tal.