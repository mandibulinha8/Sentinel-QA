# SentinelQA Reference App

Aplicación web de referencia para desarrollar y evaluar objetivamente el framework
(ver `docs/adr/ADR-0010-benchmark-strategy.md`). ERPNext sigue siendo el benchmark
principal real; esta app es el entorno de desarrollo/CI determinista.

## Funcionalidades

- **Login** con validación, errores accesibles (`role=alert`) y sesión en sessionStorage.
  Cuentas demo: `admin@reference.local / Admin#123` (rol admin) y
  `user@reference.local / User#123` (rol user).
- **SPA** con navegación por hash (`#/login`, `#/dashboard`, `#/profile`) y guarda de ruta.
- **CRUD de clientes**: tabla dinámica con búsqueda, filtro de estado, creación/edición
  en modal, borrado con confirmación en dos pasos (solo admin), validaciones del API
  (incluido email duplicado), estados asíncronos (loading/error/retry).
- **Permisos**: el rol `user` no ve la acción de borrado.
- **Iframe** same-origin (`/iframe-inner.html`) con demo de eco para automatización
  cross-frame.

## Convenciones de identidad semántica

- `data-testid` estables en todos los interactivos (`login.email`, `customers.add`,
  `customer-form.submit`, …).
- Roles accesibles y labels (`<label htmlFor>`), `role="alert"`/`role="status"` en
  mensajes, `aria-live` en el eco del iframe.
- Datos deterministas: seeds fijos, latencia simulada de 250 ms.

## Desarrollo

```bash
pnpm install          # desde la raíz del monorepo
pnpm --filter @sentinelqa/reference-app dev       # http://localhost:5173
pnpm --filter @sentinelqa/reference-app build
pnpm --filter @sentinelqa/reference-app preview   # http://localhost:5173
pnpm --filter @sentinelqa/reference-app typecheck
```

## Advertencia

Los defectos intencionados están documentados en `KNOWN_ISSUES.md`; ese fichero no
forma parte del contexto que recibe la IA del framework durante las evaluaciones.