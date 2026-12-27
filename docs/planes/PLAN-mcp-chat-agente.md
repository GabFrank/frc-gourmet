# PLAN — MCP para agentes (#359) y chat embebido con agente (#366)

Estado: **borrador para auditoría y decisión de Gabriel**. No se programa nada hasta su OK.
Base: `develop` @ c1a0577b (alpha.209). Autor: CEO FRC Gourmet, 27/12/2026.

## 1. Por qué un solo plan

Las dos issues necesitan la misma pieza: un catálogo de herramientas MCP sobre los handlers
existentes, filtrado por los permisos de un usuario. #359 lo pensó como un proceso aparte que habla
con `/api/rpc`; #366 (contrato acordado con Loom) lo pide **dentro del servidor** como `/api/mcp`
(MCP streamable HTTP). Hacer los dos es duplicar la lista blanca, las descripciones y los tests.

**Propuesta:** un solo `/api/mcp` en el servidor de Gourmet. Lo usan:
- los bots de Loom (hoy entran por `gourmet-ops` a `/api/rpc` adivinando parámetros) — #359;
- el modo «modelo directo» y el modo Loom del widget — #366.

`/api/rpc` no cambia: sigue siendo lo que usan la app, la PWA y `gourmet-ops`.

## 2. Lo que ya hay en el código (verificado)

- `electron/server/rpc-router.ts`: resuelve el `Usuario` del JWT, fail-closed (#357: 401 si el
  usuario no existe o está inactivo), lo pone en AsyncLocalStorage con `withRequestUser` y llama
  `invokeHandlerWithContext(method, ctx, ...params)`. `ensurePermission` usa ese usuario.
- `canalBloqueado(method)`: deny-list por nombre (`BLOCKED_CHANNELS`) y por prefijo (`window:`).
- `auth-routes.ts` firma JWT con `@fastify/jwt` (access + refresh rotado, `LoginSession`).
- `device-auth-routes.ts`: ingreso por QR (device authorization grant) con los permisos de quien
  aprueba.
- SSE con token efímero (`kds-sse-routes.ts`, `mesa-sse-routes.ts`).
- En el PR #409 (nube, sin mergear) existe `electron/server/nube-lectura.ts`: clasificación de
  lecturas por prefijo + test que revisa el cuerpo de cada handler y detecta los `get-*` que
  escriben (`LECTURAS_QUE_ESCRIBEN`). **Se reusa** como red de seguridad del catálogo de lectura,
  pero el catálogo MCP es una lista blanca **por nombre** (curada), no por prefijo.
- No hay dependencia `@modelcontextprotocol/sdk` en `package.json`.

## 3. Diseño

### 3.1 Catálogo (`electron/mcp/catalogo/*.ts`)
Cada herramienta = un objeto:
`{ nombre, metodoRpc, descripcion (es), esquemaEntrada (zod → JSON Schema), mapearParams(args) → params[],
  recortarRespuesta(result), permisoRequerido, tipo: 'lectura' | 'escritura', confirmacion: boolean }`.
- `mapearParams` existe porque los handlers reciben arrays posicionales (`[desde, hasta, {page}]`);
  el agente ve argumentos con nombre.
- `recortarRespuesta` limita filas (paginado obligatorio, tope 200) y saca campos sensibles
  (hash de clave, tokens, datos de salud de la ficha #407).
- Si una herramienta no está en el catálogo, **no existe** para el agente aunque el canal exista en
  `/api/rpc`.
- Fuente de las descripciones: `docs/runbooks/` y la guía de API del CEO (sección por dominio).

Catálogo v1 (solo lectura), por dominio: ventas del día y por rango, cajas abiertas/cerradas y su
resumen, pedidos online (lista, detalle, cola), cuentas de tienda e historial, clientes (buscar),
productos y precios, stock por producto, funcionarios (sin salud), vales y solicitudes, reportes de
ventas por categoría. ~25 herramientas; la lista exacta va en un anexo antes de programar.

### 3.2 `/api/mcp` (`electron/server/mcp-routes.ts`)
- MCP streamable HTTP con el SDK oficial (`@modelcontextprotocol/sdk`, servidor sin estado por
  pedido). Solo en modo servidor/web; una caja SQLite aislada no lo registra.
- Auth: el mismo `authenticate` del JWT + resolución del `Usuario` igual que `rpc-router.ts`
  (se extrae a una función común `resolverUsuarioDelJwt` para no duplicar el fail-closed).
- `tools/list` devuelve solo las herramientas cuyo `permisoRequerido` tiene el usuario.
- `tools/call` → valida con zod → `canalBloqueado` (defensa en profundidad) →
  `withRequestUser(usuario, () => invokeHandlerWithContext(...))` → `recortarRespuesta`.
- En `cloud-readonly` (nube) solo se listan las de `tipo: 'lectura'`.

### 3.3 Identidad del agente (#359 fase 2)
- Usuario de sistema por agente (`BOT_<nombre>`, sin login por contraseña) con rol propio y solo
  los permisos que necesita. El historial (`createdBy`) dice «lo hizo el bot X».
- Alta por el flujo de QR existente (lo aprueba una persona con `USUARIOS_GESTIONAR`), token de
  larga duración **revocable** (se revoca desactivando el usuario: ya es fail-closed).
- Permiso nuevo `MCP_USAR` (sin él, `/api/mcp` da 403 aunque el JWT sea válido).

### 3.4 Token delegado para el chat (#366)
- `POST /api/chat/token` (usuario logueado con `CHAT_AGENTE_USAR`) → JWT `aud:"mcp"`, 5 min, sin
  refresh, con `conv_id` y `scope` = nombres de herramientas permitidas.
- `rpc-router.ts` **rechaza** los tokens `aud:"mcp"` (solo valen en `/api/mcp`). Así un token que
  se filtra al proveedor de IA o a Loom no sirve para login, usuarios, permisos ni configuración.

### 3.5 Registro (`McpLlamada`, migración PG + SQLite)
`id, usuario_id, agente (nombre del bot o 'chat'), conv_id, herramienta, params_resumen (sin datos
sensibles, tope 2 KB), resultado ('ok' | código de error), filas, duracion_ms, created_at`.
Pantalla de consulta en Sistema › Auditoría (solo lectura, permiso `MCP_AUDITAR`).

### 3.6 Escrituras (fase 4, no en v1)
De a una familia, empezando por las que tienen runbook (vincular cuentas de la tienda, avanzar
pedidos online). Cada escritura exige confirmación humana explícita por acción (ficha Sí/No en el
widget, o la aprobación de Loom), con `aprobadoPor` + motivo en `McpLlamada`; nunca un texto que el
agente leyó en un pedido o un mensaje. Límite de acciones por hora por agente y modo «solo proponer».
**Nada de punto de venta, cobro o factura** en la lista de escritura sin la prueba real de cobrar y
facturar (incidente alpha.159).

### 3.7 Widget de chat (#366)
- `ChatAgenteConfig` (entidad + migración): modo `LOOM` | `MODELO`, endpoint A2A + secreto o
  proveedor/modelo/clave, skill/prompt del SaaS, roles habilitados. Claves cifradas en el servidor,
  nunca al navegador.
- `electron/server/chat-routes.ts`: proxy. El navegador nunca habla con Loom ni con el proveedor.
  Modo MODELO: loop de tool-calls contra el catálogo (in-process, mismo camino que `/api/mcp`).
  Modo LOOM: A2A `message/stream` por SSE con el token delegado para que Loom lo inyecte en su MCP.
- Componente `src/app/shared/components/chat-agente/`: botón flotante, panel arrastrable (posición
  por usuario), streaming, fichas Sí/No, estado «agente no disponible» si no hay internet. El POS
  sigue igual si el chat falla.

## 4. Fases y entregables

| Fase | Qué | Depende de | Prueba de aceptación |
|---|---|---|---|
| F1 | Catálogo de lectura + `/api/mcp` + `MCP_USAR` + `McpLlamada` + extracción de `resolverUsuarioDelJwt` | nada | un cliente MCP lista y llama herramientas con token de un usuario; una herramienta fuera del catálogo no existe; un usuario sin permiso no la ve; tests contra servidor de prueba SQLite y PG |
| F2 | Usuarios `BOT_*` + alta por QR + runbook «dar de alta un agente» | F1 | `gourmet-ops` (o un bot de prueba) opera con su usuario y el historial lo nombra |
| F3 | Widget modo MODELO + token delegado + `ChatAgenteConfig` | F1 | chat en el sandbox web contesta ventas del día; el token `aud:mcp` da 401 en `/api/rpc` |
| F4 | Modo LOOM (A2A) | canal A2A en Loom (issue de Loom) | conversación con un bot de Loom con los permisos del usuario logueado |
| F5 | Escrituras con confirmación, de a una familia | F3/F4 | ficha Sí/No, registro con `aprobadoPor` |

Cada fase es su propio PR por el ciclo FRC (plan de la fase → auditoría → OK → implementación →
auditoría del diff → build/check/test:all → UI en sandbox → CI → merge con OK).

## 5. Riesgos

- **Fuga de datos al proveedor de IA (modo MODELO):** todo lo que devuelve una herramienta sale de
  Don Franco. Mitigación: `recortarRespuesta` sin datos sensibles, nada de salud ni documentos, y la
  decisión de Gabriel sobre qué proveedor se acepta.
- **Inyección de instrucciones:** un pedido o nombre de cliente con texto malicioso. Mitigación: v1
  solo lectura; escrituras solo con confirmación humana fuera del texto del modelo.
- **Handlers `get-*` que escriben:** cubierto por catálogo por nombre + el test de `nube-lectura`.
- **Carga en el servidor del local:** tope de filas, paginado, límite de llamadas por minuto por
  usuario.
- **Choque con PRs abiertos:** #409 (nube) toca `rpc-router.ts`; F1 se arma sobre develop después
  del merge de #409 o se rebasa. #407 (solicitudes) suma permisos y campos de ficha que el
  recorte tiene que excluir.

## 6. Decisiones para Gabriel

1. ¿Un solo `/api/mcp` en el servidor para las dos issues (recomendado) o el MCP externo de #359?
2. Proveedor y modelo del modo MODELO (y si se acepta mandarle datos de ventas).
3. ¿Qué roles ven el chat en la v1? (propuesta: propietario, gerente, admin).
4. Orden: F1+F2 primero (sirve ya a los bots) y el widget después, o el widget antes.

## 7. Fuera de alcance

Exponer `/api/mcp` fuera de `app.frc-gourmet.com`/red del local sin Cloudflare Access; operaciones
de configuración, usuarios, permisos, backups o base de datos por MCP; FRC Comercial (lo adopta
después con el mismo esquema).
