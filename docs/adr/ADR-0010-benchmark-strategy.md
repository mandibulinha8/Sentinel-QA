# ADR-0010 — Estrategia de benchmark: reference-app en desarrollo, ERPNext en evaluación

- **Estado:** aceptado
- **Fecha:** 2026-12-10

## Contexto
§21 pide una app de referencia propia para medir objetivamente el framework; la sección final exige ERPNext como
benchmark principal real (frappe_docker, versión fija, puerto configurable, restauración de estado) y prohíbe
SauceDemo/TodoMVC como benchmark principal, así como meter lógica ERPNext en el core.

## Decisión
- **Dos pistas separadas:**
  1. `apps/reference-app`: app web propia (Vite+React) con las características de §21 (login, formularios, CRUD,
     tablas, modales, permisos, SPA, iframes, dinámicos, validaciones, estados asíncronos, errores
     intencionados, cambios controlados de locators, canvas). Se usa para **desarrollo y tests CI** del framework
     (determinista, rápida, controlable — permite inyectar fallos y mutaciones a demanda).
  2. `apps/benchmark`: harness ERPNext (docker-compose con versión fija, puerto configurable vía `.env`, default
     8570 para no chocar con servidores de inferencia), seeds de datos (usuarios/roles, clientes, productos,
     presupuestos, pedidos, facturas), restauración de estado entre evaluaciones y runner de métricas.
- ERPNext se trata como **aplicación externa real**: cero modificaciones a su código; cero lógica específica en
  core (verificado por test de dependencias: ningún paquete core importa identificadores de la app evaluada).
- **Separación expectations/conocimiento**: los escenarios de evaluación y las expectativas viven en
  `apps/benchmark/expected/` y nunca se inyectan al agente/explorador; el harness las compara post-hoc.
- Métricas del benchmark: descubrimiento, identificacón de elementos, robustez de locators, estados, flujos,
  generación de casos, automatización, reglas de negocio, datos de prueba, permisos, regresiones, diagnóstico,
  self-healing, rendimiento, tokens.
- Generalización: Twenty CRM, OpenProject, Nextcloud, Grafana como sesiones de evaluación posteriores
  documentadas (mismo harness genérico).

## Alternativas consideradas
- Desenvolver directamente contra ERPNext: ciclo lento (Docker pesado, UI compleja), CI inviable y riesgo de
  acoplar el core a Frappe. Descartado como pista de desarrollo; se mantiene como evaluación.
- SauceDemo/TodoMVC: explícitamente descartados por las instrucciones.

## Consecuencias
- El framework se desarrolla y testea rápido; la realidad ERPNext valida generalización desde fase 3.
- Los informes de benchmark deben distinguir métricas de reference-app (controladas) de ERPNext (reales).
- Requisito de entorno para benchmark: Docker + recursos (MariaDB/Redis); documentado en `apps/benchmark/README`.