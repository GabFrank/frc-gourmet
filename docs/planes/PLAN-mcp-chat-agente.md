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
- El token trae un claim `tipo: 'chat' | 'bot'`. Permiso base por tipo: `bot` exige `MCP_USAR`;
  `chat` exige `CHAT_AGENTE_USAR` y un rol habilitado en `ChatAgenteConfig`. El `scope` del token
  tiene que ser subconjunto del catálogo **y** de los permisos actuales del usuario.
- `tools/call` → valida con zod → **vuelve a chequear** el permiso base del tipo, `permisoRequerido` y
  el `scope` del token contra el usuario recargado de la base en cada llamada (no alcanza con filtrar en
  `tools/list`: no todos los handlers llaman `ensurePermission`) → `canalBloqueado` (defensa en
  profundidad) → `withRequestUser(usuario, () => invokeHandlerWithContext(method, ctx, ...params))`
  con el mismo `ctx` (`userId`, `deviceId`) que arma `rpc-router.ts` → `recortarRespuesta`.
- `resolverUsuarioDelJwt` devuelve `{ usuario, ctx }` y corta con 401/503 **también si no hay
  `dataSource`** (hoy `rpc-router.ts` invoca sin usuario en ese caso).
- SDK: spike al inicio de F1 para fijar la versión de `@modelcontextprotocol/sdk` compatible con
  TypeScript 4.9 + `moduleResolution: node` (no lee `exports`) y Node 18 de Electron 24, y probar el
  transporte streamable HTTP sobre `reply.raw` de Fastify 4. Si no entra, se implementa el subconjunto
  JSON-RPC de MCP (`initialize`, `tools/list`, `tools/call`) a mano, sin SDK.
- En `cloud-readonly` (nube) solo se listan las de `tipo: 'lectura'`.
- `/api/mcp` solo acepta el token en `Authorization: Bearer` (nunca `?token=`), y los errores del SDK
  se loguean sin cabeceras ni cuerpo (hoy `rpc-router.ts:204` loguea el error completo).
- Rate limit: el `keyGenerator` (`rate-limit-key.ts:28`, hoy verifica solo con el secreto principal)
  aprende a verificar el namespace MCP para que cada bot/usuario tenga su bucket, y `/api/mcp` tiene
  tope propio (no el genérico de 300/min por IP de `server.ts:128-136`, compartido detrás del túnel).

### 3.3 Identidad del agente (#359 fase 2)
- Usuario de sistema por agente, marcado con una columna nueva `usuario.es_agente` (no por prefijo
  de nickname, que un admin puede crear o renombrar), sin login por contraseña, con rol propio y solo
  los permisos que necesita. El historial (`createdBy`) dice «lo hizo el bot X».
- Alta por un emisor nuevo (no el QR de staff, que da access + refresh de 30 días sin `aud` y entra
  a todo `/api/rpc`): lo aprueba una persona con `USUARIOS_GESTIONAR` y emite un token `aud:"mcp"`
  de larga duración, **revocable**: columna nueva `usuario.token_version` (migración en 3.5), va como claim y
  `resolverUsuarioDelJwt` la compara en cada llamada; desactivar el usuario o subir la versión lo corta.
- Un usuario `es_agente` nunca obtiene token de staff: se rechaza en `rpc-router.ts` y también en
  login (`auth-routes.ts:37`), refresh (`:138`), reset de clave (`:216`, `:223`) y
  `device/approve`/`device/token` (`device-auth-routes.ts:47`, `:70`). Su `password` (obligatoria en
  `usuario.entity.ts:29`) se guarda como hash aleatorio que nadie conoce.
- Permiso nuevo `MCP_USAR` (sin él, `/api/mcp` da 403 aunque el JWT sea válido).

### 3.4 Token delegado para el chat (#366)
- El token delegado lo emite **adentro del servidor** `chat-routes.ts` (usuario logueado con
  `CHAT_AGENTE_USAR`): no hay endpoint que lo devuelva al navegador (XSS). JWT `aud:"mcp"`,
  `tipo:'chat'`, 5 min, sin refresh, con `conv_id`, `jti` (registrado en `McpLlamada`) y `scope`.
- **Lista blanca, no lista negra:** `/api/mcp` verifica con un `namespace` propio de `@fastify/jwt`
  (secreto distinto, `allowedAud: 'mcp'`), y el `authenticate` común (`auth-middleware.ts`) rechaza
  **cualquier** token que traiga `aud`. Así un token `aud:"mcp"` filtrado no sirve en `/api/rpc`,
  `/api/files` ni, lo más grave, `/api/auth/device/approve` (aprobar un QR y sacar un refresh de 30
  días). El rechazo de `aud` en `auth-middleware.ts:21` es un chequeo explícito después de `jwtVerify`.
  Además, las rutas que verifican con el secreto principal **sin** `authenticate`
  (`file-routes.ts:94,101` con `?token=`, `rate-limit-key.ts:28`, `restoreSession` en
  `auth.handler.ts:198`) quedan cerradas porque el namespace MCP usa otro secreto.
  Test: un token `aud:"mcp"` da 401 en cada ruta con `authenticate`, en `/api/files/by-url?token=` y en
  `restoreSession`.
- Revocación: como `/api/mcp` recarga usuario y permisos en cada llamada, sacarle `CHAT_AGENTE_USAR`
  o desactivar el usuario corta el token delegado al instante, sin esperar los 5 minutos.

### 3.5 Registro (`McpLlamada`, migración PG + SQLite)
`id, usuario_id, agente (nombre del bot o 'chat'), conv_id, jti, herramienta, params_resumen (tope
2 KB, armado por una función `resumirParams` de cada herramienta del catálogo: CI, teléfono y
búsquedas de clientes cuentan como sensibles y no se guardan), resultado ('ok' | código de error), filas, duracion_ms, created_at`.
Pantalla de consulta en Sistema › Auditoría (solo lectura, permiso `MCP_AUDITAR`).
Migraciones con el patrón `isPg ? … : …` + `hasColumn` (como `1796200000000-AguinaldoManualParcial.ts`),
registradas en `getMigrations()`; incluyen `usuario.es_agente` y `usuario.token_version` (F2); los permisos `MCP_USAR`, `MCP_AUDITAR`, `CHAT_AGENTE_USAR` y
`CHAT_AGENTE_CONFIGURAR` se siembran con seed idempotente (`seed-system.ts`).

### 3.6 Escrituras (fase 4, no en v1)
De a una familia, empezando por las que tienen runbook (vincular cuentas de la tienda, avanzar
pedidos online). Cada escritura crea una **acción pendiente en el servidor** (id + hash de los
parámetros) y no se ejecuta hasta que una persona la aprueba por un endpoint con su sesión normal (no
con un token `aud:mcp`); nunca un argumento de la herramienta tipo `confirmado: true` ni un texto que
el agente leyó en un pedido o un mensaje. En el widget (modos MODELO y LOOM) aprueba el usuario en la
interfaz de Gourmet; para bots, la persona que el alta del bot designa. `aprobadoPor` + motivo en
`McpLlamada`. Límite de acciones por hora por agente y modo «solo proponer».
**Nada de punto de venta, cobro o factura** en la lista de escritura sin la prueba real de cobrar y
facturar (incidente alpha.159).

### 3.7 Widget de chat (#366)
- `ChatAgenteConfig` (entidad + migración): modo `LOOM` | `MODELO`, endpoint A2A + secreto o
  proveedor/modelo/clave, skill/prompt del SaaS, roles habilitados. Claves en el llavero del
  servidor con keytar (como `getJwtSecret`), nunca en la base en claro ni al navegador.
- `electron/server/chat-routes.ts`: proxy. El navegador nunca habla con Loom ni con el proveedor.
  Modo MODELO: loop de tool-calls contra el catálogo (in-process, mismo camino que `/api/mcp`).
  Modo LOOM: A2A `message/stream` por SSE con el token delegado para que Loom lo inyecte en su MCP.
- Componente `src/app/shared/components/chat-agente/`: botón flotante, panel arrastrable (posición
  por usuario), streaming, fichas Sí/No, estado «agente no disponible» si no hay internet. El POS
  sigue igual si el chat falla.

## 4. Fases y entregables

| Fase | Qué | Depende de | Prueba de aceptación |
|---|---|---|---|
| F1 | Spike del SDK + catálogo de lectura + `/api/mcp` con namespace JWT propio + `authenticate` que rechaza `aud` + `MCP_USAR` + `McpLlamada` + `resolverUsuarioDelJwt` | merge de #409 (reusa `nube-lectura.ts` y `cloud-readonly`) | un cliente MCP lista y llama herramientas con token de un usuario; una herramienta fuera del catálogo no existe; un usuario sin permiso no la ve; tests contra servidor de prueba SQLite y PG |
| F2 | Usuarios `BOT_*` + emisor de token `aud:mcp` de larga duración revocable + rechazo de `BOT_*` en `/api/rpc` + runbook «dar de alta un agente» | F1 | `gourmet-ops` (o un bot de prueba) opera con su usuario y el historial lo nombra |
| F3 | Widget modo MODELO + token delegado + `ChatAgenteConfig` | F1 | chat en el sandbox web contesta ventas del día; el token `aud:mcp` da 401 en `/api/rpc` |
| F4 | Modo LOOM (A2A) | canal A2A en Loom (issue de Loom) | conversación con un bot de Loom con los permisos del usuario logueado |
| F5 | Escrituras con confirmación, de a una familia | F2 (bots) y F3 (widget); F4 no bloquea | ficha Sí/No, registro con `aprobadoPor` |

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

## 8. Auditoría del plan (27/12/2026, 2 agentes)

- Seguridad: **APROBADO CON OBSERVACIONES.** Sección 2 verificada contra el código. Huecos: `authenticate`
  no mira `aud` (token delegado servía en `/api/files` y `/api/auth/device/approve`); el token de bot por
  QR era un token de staff que saltaba el catálogo; fail-closed sin `dataSource`; re-chequear permisos
  en `tools/call`; revocación del token de 5 min. → Aplicadas en 3.2, 3.3 y 3.4.
- Viabilidad: **APROBADO CON OBSERVACIONES.** Pasar `ctx` al handler; spike del SDK por TS 4.9 +
  `moduleResolution: node`; registrar migraciones y sembrar permisos; F1 depende de #409; F5 no depende
  de F4; emisor nuevo de token largo en F2. → Aplicadas en 3.2, 3.3, 3.5 y la tabla de fases.
- Como cambiaron el cómo del token y del alta de bots, el plan se volvió a auditar.

## 9. Segunda auditoría (27/12/2026 03:00, 1 agente, seguridad)

**APROBADO CON OBSERVACIONES** (sin escalada de permisos). Aplicadas: `token_version` y `es_agente`
como columnas (3.3, 3.5); bloqueo de agentes en login/refresh/reset/QR (3.3); claim `tipo` y permiso
base por tipo (3.2); rate limit por namespace MCP (3.2); aprobación como acción pendiente en el
servidor (3.6); token del chat emitido adentro del servidor con `jti` (3.4); `resumirParams` y sin
`?token=` (3.2, 3.5); rutas que verifican sin `authenticate` en los tests (3.4); F5 depende de F2;
claves con keytar (3.7). No cambian el qué ni el cómo general: no hace falta otra vuelta.
