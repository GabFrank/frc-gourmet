# Pedidos Online / Storefront (webapp pública de clientes)

> Subsistema tipo iFood: **PWA pública** para que clientes finales hagan pedidos, con superficie HTTP **aislada** (`/pub/*`), **auth de cliente propia** (separada del staff) y **bandeja de aceptación** en el PdV. Solo corre en **modo `server`** (Fastify + `/tienda`). Introducido 2026-07-08+.

## Proyecto storefront (tercer proyecto Angular)

Hermano de `mobile` en el monorepo: `angular.json` → `projects: ['frc-gourmet', 'mobile', 'storefront']`, root `projects/storefront`, salida `dist/storefront`.
- Build: `npm run build:storefront` = `ng build storefront --base-href /tienda/` (⚠️ **base-href obligatorio** o los assets rompen). Incluido en `build:prod`.
- Standalone + rutas lazy (`projects/storefront/src/app/app.routes.ts`): `''` (MenuPage), `producto/:id`, `pizza/:productoId/:saborId`, `carrito`, `checkout`, `login`, `mis-pedidos`, `cuenta`.
- Core (`projects/storefront/src/app/core/`): `public-api.service.ts` (cliente de `/pub/rpc`, `POST {base}/pub/rpc {op, params}` con Bearer, refresh en 401 y reintento único, refresh en `localStorage 'frc_sf_refresh'`), `auth.service.ts`, `cart.service.ts`, `menu.service.ts`, `config.service.ts`.

## Aislamiento de superficie (regla dura)

**El cliente final NUNCA toca `/api/rpc`** (que puede invocar ~800 handlers con JWT de staff). Toda operación pública pasa por `POST /pub/rpc {op, params}` acotado por una **whitelist explícita** (`PUBLIC_OPERATIONS` en `electron/server/public-routes.ts`); un `op` no whitelisteado → **403**. Rate limit propio 120/min. Cada op se registra con `registerPublicOperation('menu.get', {channel, requiresAuth})`.

**A nombre de quién corre (#365, nov 2026):** cada op de `/pub/rpc` se ejecuta dentro de `comoSistemaOnline()`, con el usuario de servicio `SISTEMA_ONLINE` (inactivo, sin roles; ver [auth-permissions.md](../architecture/auth-permissions.md#usuario-sistema--online-en-rutas-públicas-365-nov-2026)). Lo creado por clientes queda `created_by = SISTEMA_ONLINE` y un `ensurePermission` dentro de una op pública falla en lugar de heredar los permisos de la consola. Sin ese usuario resoluble → 503 `servicio_no_disponible`.

Hoy son **15 ops**: `menu.get`, `tienda.config`, `zonas.get`, `mesa.get`, `pedido.crear`/`pedido.mis`/`pedido.estado` y las 9 de `auth.*`. Se registran desde los propios handlers (`pedidos-online.handler.ts:271`, `pedidos-online-config.handler.ts:126`, `pedidos-online-pedidos.handler.ts:518-524`, `pedidos-online-auth.handler.ts:319-327`).

También: `/pub/health`, `/pub/producto-image/*` (fotos de menú estáticas, `server.ts:165`), y `/tienda/` (SPA `dist/storefront` con fallback, registrada **antes** del static de mobile en `/`).

> Para agregar una feature pública: `registerPublicOperation` + un handler que lea **`event._customerId`** (nunca un userId de staff). Jamás exponer un channel suelto.

### Dos JWT completamente separados

- **Staff:** `@fastify/jwt` + secret de `jwt-secret.utils`, autoriza `/api/rpc`.
- **Cliente:** `electron/utils/customer-jwt.utils.ts` — `jsonwebtoken` con **secret propio** (keytar `customer-jwt-secret`, fallback file `customer-jwt-secret.local`), `aud:'customer'`, access TTL 30m, payload `{ sub: cuentaClienteId, tel, clienteId }`. Un token de cliente no sirve para `/api/rpc` y viceversa.

Propagación: `public-routes.ts` arma `ctx = {userId:null, deviceId:null, customerId}` → `invokeHandlerWithContext` → `handler-registry.ts` inyecta `fakeEvent._customerId`.

## Modelo de datos (`src/app/database/entities/pedidos-online/`)

**Enums** (`pedido-online.enums.ts`): `TipoPedidoOnline {PICKUP, DELIVERY, MESA_QR}`, `EstadoPedidoOnline {RECIBIDO→ACEPTADO→EN_PREPARACION→LISTO→EN_CAMINO→ENTREGADO; RECHAZADO, CANCELADO}`, `CanalPedidoOnline {WEB, QR_MESA, WHATSAPP}`, `MetodoPagoOnline {EFECTIVO, BANCARD, UPAY, PAGOPAR}`.

Todas con `createForeignKeyConstraints: false` (desacoplan borrado):

| Entity | Tabla | Rol |
|---|---|---|
| `PedidoOnline` | `pedidos_online` | "Envelope" inbound **antes** de convertirse en `Venta`. `numero` único (`PO-000001`), `estado` (def RECIBIDO, indexado), snapshots de cliente, `tipoPedido`, `metodoPago`, `fechaProgramada` (null=ASAP), montos, `latitud`/`longitud` (Fase D), `direccionEntrega`, vínculos sueltos `ventaId`/`deliveryId`/`mesaId`, `motivoRechazo`, `zonaDelivery`, `referenciaDireccion`, `notas`, `moneda`, timestamps de estado |
| `PedidoOnlineItem` | `pedido_online_items` | `productoId`/`presentacionId?`, snapshots de nombre, `precioUnitario`/`subtotal` **congelados**, `personalizacion` como **texto JSON** `{opcion, sabores, adicionales, observaciones, notaLibre}` |
| `CuentaCliente` | `cuentas_cliente` | Cuenta de cliente final **separada de `Usuario`**. `telefono` (único, nullable), `email`, `passwordHash?` (bcrypt), `cliente` FK opcional al `Cliente` interno |
| `ZonaDelivery` | `zonas_delivery` | `nombre`, `poligono` (GeoJSON en texto; el servidor resuelve el pin del cliente), `precioDelivery` (**tarifa del PdV, una por zona**: el envío y la atribución del delivery por teléfono), `tarifa` (fallback sin tarifa), `montoMinimo`, `orden` (gana la menor si se superponen), `activa` |
| `TiendaOnlineConfig` | `tienda_online_config` | Fila única. `activa` (master switch), branding, `permitePickup/Delivery`, `prepTimeMinutos`, `montoMinimoPedido`, `aceptacionAutomatica`, `horariosJson` |
| `CustomerRefreshToken` | `customer_refresh_tokens` | Refresh de cliente (`tokenHash` sha256, revocación) |
| `CodigoOtp` | `codigos_otp` | OTP de login (`codigoHash` bcrypt, TTL, intentos) |

**Flags en `Producto`:** `disponibleOnline` (se publica en la carta) y `pausadoOnline` ("86ing" — pausa temporal sin despublicar). Se **revalidan al crear el pedido**, no solo al publicar el menú.

**Migrations:** `1783520460210-AddOnlineFieldsToProducto`, `…211-AddCuentasClienteYOtp`, `…212-AddPedidosOnline`, `1783525141550-AddTiendaConfigYCustomerRefresh`, `1783740826975-CuentaClienteTelefonoNullable`, `1783741165054-AddUbicacionPedidoOnline`, `1785082533104-AddMesaQrAutoservicio`.

> Una versión previa de este doc advertía que estos timestamps eran «rounded, contra la convención». **Es falso** — son epoch-ms reales; las tres primeras comparten el mismo milisegundo con sufijo secuencial `210/211/212` para forzar el orden. Sirven de ejemplo válido.

## Auth de cliente (`electron/handlers/pedidos-online-auth.handler.ts`)

Todas las ops vía `/pub/rpc`:
- **OTP WhatsApp:** `auth.otp.request` (OTP 6 dígitos, hash bcrypt, TTL 5min, anti-spam 3/min) + `auth.otp.verify` (máx 5 intentos, get-or-create de cuenta). **Modo dev:** si faltan credenciales de WhatsApp Cloud, `whatsapp-sender.ts` usa `provider='dev-log'` y el handler **devuelve `devCodigo` en la respuesta** para probar sin WhatsApp (con credenciales reales nunca se echoa).
- **Email/password:** `auth.registrar`, `auth.login` (identificador = teléfono o email).
- **Google:** `auth.google` verifica el ID token contra `oauth2.googleapis.com/tokeninfo` (chequea `aud === GOOGLE_CLIENT_ID` env + `email_verified`).
- **Sesión:** `emitirSesion` firma access + emite refresh; `auth.refresh` rota, `auth.logout` revoca; `auth.me`/`auth.perfil.update` requieren JWT.

> OTP de pedidos online usa **WhatsApp Cloud API (Meta)** (`whatsapp-sender.ts`, config por env `WHATSAPP_CLOUD_TOKEN`/`WHATSAPP_PHONE_NUMBER_ID`). Es **distinto** del WhatsApp de notificaciones/resumen de caja, que usa Evolution API. → [domains/financiero-caja-mayor.md] y notificaciones.

## Flujo de pedido y bandeja PdV

**Creación** (`pedidos-online-pedidos.handler.ts:236`, `crear-pedido-online`, **`optionalAuth`**: PICKUP/DELIVERY exigen cuenta autenticada — se valida dentro del handler —, MESA_QR admite invitado con solo el nombre):
- Recalcula **todo server-side** desde el catálogo (no confía en precios del cliente): `resolveOpcion` por tipo de producto, `resolveAdicionales` valida contra `RecetaAdicionalVinculacion`.
- Valida por ítem `disponibleOnline && !pausadoOnline && activo && esVendible`; tienda abierta (`estaAbierta`); tipo habilitado; mínimo global; DELIVERY exige coords o dirección.
- **Congela precios** en los items + snapshot `personalizacion` JSON. Número `PO-000001` (con reintento por colisión).
- Entra **RECIBIDO**, o **ACEPTADO** directo si `cfg.aceptacionAutomatica`. Lecturas del cliente: `pedido.mis`, `pedido.estado`.

**Bandeja PdV** (`pedidos-online-admin.handler.ts`, vía `/api/rpc`, permiso `VENTAS_PDV`):
- `get-pedidos-online-admin`, `contar-pedidos-online-pendientes` (RECIBIDO+ACEPTADO, para badge/sonido).
- `aceptar-pedido-online` (solo desde RECIBIDO; opcionalmente recibe `{ventaId}`), `rechazar-pedido-online` (desde RECIBIDO **o** ACEPTADO, con motivo en UPPERCASE), `avanzar-estado-pedido-online` (máquina `TRANSICIONES`: ACEPTADO→EN_PREPARACION→LISTO→{EN_CAMINO,ENTREGADO}→ENTREGADO), `vincular-venta-pedido-online`. CRUD de zonas. Todos con `ensurePermission('VENTAS_PDV')`.
- **Materialización a `Venta`:** existe el puente `materializarPedidoOnlineEnVenta` (`ventas.handler.ts:147`, ver sección MESA_QR) — pero **exige `mesaId`**: lanza `'El pedido no es de mesa (sin mesaId)'` para PICKUP/DELIVERY. Para esos dos tipos **no hay ningún camino de materialización**: el cajero retipea la venta a mano. `vincular-venta-pedido-online` existe y está cableado hasta `repository.service.ts:526`, pero ningún componente lo llama. Ver «Huecos conocidos» abajo.
- Componente `src/app/pages/ventas/pedidos-online/list-pedidos-online.component.ts` — **auto-refresh por polling cada 15 s** (no hay SSE para la bandeja, a diferencia del KDS).

## Pizza online (sabor × tamaño + mitad y mitad) — Fases E1/E2

- Producto **`ELABORADO_CON_VARIACION`**. Precio de cada celda (sabor × tamaño) vive en **`RecetaPresentacion`** (join `Sabor` × `Presentacion`), NO en la receta.
- `getPizzaConfig(dataSource, producto?)` (`pedidos-online-config.handler.ts:56`) delega en `getVariacionConfig` y **respeta el override por producto** (`Producto.maxVariacionesSimultaneas` / `estrategiaPrecioVariacion`, cambio del 2026-08-18); **`PdvConfig`** (`pizzaMaxSabores` def 2, `pizzaEstrategiaPrecio` `MAYOR_PRECIO` def | `PROMEDIO`) es el fallback global. Ambos callers pasan el producto.
- **Menú** agrupa POR SABOR (UI iFood): cada sabor con `precios[]` por tamaño + `precioDesde`. Rutas `pizza/:productoId/:saborId`.
- **Cotización** (`crear-pedido-online`): item `{opcion:{tipo:'PIZZA', presentacionId, saborIds:[...]}}`. Busca `RecetaPresentacion` de cada (sabor × tamaño), valida existencia+precio y `≤ maxSabores`. Mitad y mitad: `Math.max` (MAYOR_PRECIO) o promedio, redondeado. Guarda desglose `sabores[]` (`proporcion=1/n`, `recetaPresentacionId`) en el snapshot. Mantiene compat con shape viejo `{recetaId}`.

## Gotchas

- Nunca exponer un pedido online por `/api/rpc`; siempre por la whitelist de `/pub/*`.
- Dos secrets/JWT independientes (staff vs cliente); el de cliente en keytar `customer-jwt-secret`.
- Precios siempre server-side y congelados; flags de producto revalidados al crear el pedido.
- `aceptacionAutomatica` cambia el estado inicial (RECIBIDO vs ACEPTADO); el contador de pendientes incluye ambos.
- Bandeja por **polling 15 s** (no realtime).
- Solo corre en **modo `server`**; en standalone/client no hay storefront.
- Migrations del dominio usan timestamps rounded consecutivos (contra la convención) — no imitar.

## Estado tras el trabajo de 2026-08-24

PICKUP y DELIVERY **ya llegan a la operación**. Lo que cambió:

| Antes | Ahora |
|---|---|
| `materializarPedidoOnlineEnVenta` exigía `mesaId` | Bifurca por canal. Con mesa reusa la cuenta; sin mesa abre una venta propia por pedido |
| Una venta sin mesa ni comanda no generaba `ComandaItem` | `ventas.canal_origen` (`LOCAL`/`WEB`/`QR_MESA`) hace explícito el «va a cocina». El gate ahora es mesa, comanda, **delivery** o web |
| Aceptar sólo cambiaba el estado | Aceptar **materializa en la misma acción** y manda a cocina |
| `PedidoOnline.deliveryId` nunca se escribía | Un DELIVERY abre su `Delivery` en la misma transacción (`crearDeliveryEnTx`) y arrastra `costoEnvio` a `venta.costoDelivery` |
| Rechazar dejaba la venta viva | Corre `cancelarVentaCompletaEnTx` en la misma transacción, y admite cancelar desde `EN_PREPARACION`/`LISTO` |
| El envío quedaba siempre en 0 | Zonas dibujadas como **polígonos**; el servidor resuelve por el pin del cliente (`geo.utils.ts`) |
| Todo con `VENTAS_PDV` | `PEDIDOS_ONLINE_VER` / `_GESTIONAR` (CAJERO+GERENTE) / `_CONFIGURAR` (GERENTE) |
| Nadie llamaba a `contar-pedidos-online-pendientes` | Dos badges en el botón DELIVERY del PdV + beep WebAudio cuando sube el conteo |
| La bandeja era una pantalla aparte | La cola vive en el **panel derecho del diálogo de delivery** |
| Los retiros iban en una sección aparte | Entran en la **lista principal** como fila, con chip `RETIRAR` en la columna DELIVERY |
| No se distinguía un pedido web de uno cargado por el cajero | Chip de canal `WEB`/`LOCAL` en la columna ESTADO |
| El panel de la cola se partía el lado derecho con el empty-state | Excluyentes, y los dos ocupan exactamente el mismo lugar |
| Con la tienda apagada seguían apareciendo el botón y el panel | Todo lo web se oculta cuando `TiendaOnlineConfig.activa = false` |
| `mis-pedidos` era carga única | Poll de 12 s que se autodetiene |

### Reglas que hay que respetar al tocar esto

- **La cuenta de una mesa es compartida.** Varios comensales de la misma mesa
  materializan en UNA `Venta`. Por eso `rechazar-pedido-online` **se niega** a
  revertir un pedido MESA_QR ya materializado (`error: 'mesa_ya_materializada'`):
  cancelar esa venta borraría los platos de los demás. No se sabe qué `VentaItem`
  vino de qué pedido — no se persiste el vínculo.
- **Revertir un cobro pide permiso aparte.** Si la venta está `CONCLUIDA`,
  rechazar exige `VENTAS_DELIVERY_CANCELAR_COBRADO`, igual que `delivery-cancelar`.
  Ese permiso **no lo tiene ningún rol plantilla** a propósito.
- **Un PICKUP no genera `Delivery`**, así que su venta no sale en la tabla del
  diálogo. Vive en la cola del panel derecho (`get-retiros-online-en-curso`),
  que es el único lugar donde se puede cobrar.
- **El panel derecho es la BANDEJA: sólo pedidos esperando confirmación**
  (`colaWeb`, estado `RECIBIDO`). Es una lista de decisiones pendientes, no de
  trabajo en curso: en cuanto se acepta uno, sale del panel y pasa a la lista
  de la izquierda, junto a los deliveries que carga el cajero.
- **Un retiro aceptado es una fila sintética de la lista** (`mapRetiroRow`),
  con `delivery: null` y `pedido` cargado. La columna DELIVERY muestra el chip
  `RETIRAR` en vez de un costo de envío que no existe, y la columna ESTADO
  lleva el chip de canal `WEB`/`LOCAL`. Seleccionarla abre un detalle propio
  con `COBRAR`/`ENTREGADO`, porque el footer de acciones opera sobre un
  `Delivery` que acá no hay.
- **Los retiros en curso se traen SIEMPRE, con la tienda encendida o apagada.**
  Apagarla no hace desaparecer los pedidos ya aceptados, y como su venta no
  sale en ninguna otra pantalla, dejar de traerlos los volvería invisibles y
  sin forma de cobrarlos. Lo que sí se apaga es la bandeja de pendientes.
- **La bandeja, el detalle y el empty-state «seleccione un delivery» son
  excluyentes** (`panelOcupado`). Cuando se renderizaban los dos, se repartían el lado derecho
  entre sí y la cola quedaba a media pantalla en vez de donde cae el detalle.
  Los tres paneles usan `flex-basis: 0`: con `auto`, el reparto 70/30 depende
  del ancho intrínseco del contenido y las tarjetas con botones lo empujaban.
- **Con `TiendaOnlineConfig.activa = false` se oculta todo lo que habla de
  pedidos web**: el botón del subheader, el panel y el poll de 15 s en el
  diálogo, y el badge rojo del botón DELIVERY del PdV. No hay pedidos posibles,
  así que un sector vacío sólo confunde.
- **El pin es obligatorio para DELIVERY**: sin coordenadas no hay polígono que
  resolver. La dirección escrita quedó como complemento para el repartidor.
- **GeoJSON va en `[lng, lat]`.** Invertirlo es el error clásico; hay un test que
  lo cubre.

### La caja a la que entra un pedido web

`materializarPedidoOnlineEnVenta` acepta un `cajaId` opcional; si no viene, usa **la
única caja abierta**. Con **ninguna** abierta falla con `no_hay_caja_abierta`, y con
**más de una** con `caja_ambigua_especificar_cajaId` — o sea que aceptar un pedido web
en un local con dos cajas abiertas exige decir cuál. No hay caja virtual "ONLINE": la
venta web entra a la misma caja que la del mostrador, y por eso aparece en su arqueo.

### Para qué existe este módulo (posicionamiento, 2026-07)

El storefront no compite con PedidosYa: lo **desplaza**. Lo que lo justifica frente a
un marketplace es **0% de comisión y 0 fee por pedido** (el POS ya es nuestro),
guaraníes sin decimales con USD/BRL nativos, **delivery propio de primera clase** sin
depender de una flota ajena, sin lock-in de hardware, **pago local y efectivo contra
entrega**, y **WhatsApp** como canal — dominante en Paraguay y ausente en las
plataformas pensadas para EE.UU. Varias decisiones que parecen huecos (no hay
pasarela, el pago es efectivo, no se pide RUC) son esa postura, no deuda.

Lo que sí se copió de los maduros: menú de fuente única con snapshot publicable, 86ing
en tiempo real, QR de mesa como PWA, zonas de delivery, tracking por estado y cuenta de
cliente con historial.

### Hosting: hoy túnel, mañana edge cloud

El `mode=server` es una PC en LAN sin TLS, y una web pública necesita ambas cosas. La
estrategia decidida en 2026-07 tiene dos etapas y **hoy corre la primera**:

1. **Túnel seguro (actual).** Cloudflare Tunnel expone el nodo `server`: TLS, dominio y
   protección DDoS **sin abrir puertos ni IP pública**. Reutiliza toda la infra
   existente. La contra es real: **la PC tiene que estar prendida y online**, porque
   cada navegación de la carta la golpea.
2. **Edge cloud (post-MVP, no construido).** Separar lecturas de escrituras, que es el
   patrón de Deliverect/Toast: la PC **publica un snapshot del menú** al cloud y el
   cloud sirve la carta sin tocarla (≈95% del tráfico); los pedidos y los webhooks de
   pago entran a una **cola durable** en el cloud, y **la PC se conecta hacia afuera**
   (nunca se expone). La fuente de verdad sigue siendo la PC.

⚠️ **Por eso el diseño es "edge-ready" desde ahora, y hay que mantenerlo así:** los
endpoints `/pub/*` son **idempotentes**, el precio y el stock se **congelan en el
pedido** (snapshot en `PedidoOnlineItem`, para que no haya disputa si el precio cambia
mientras el cliente arma el carrito), y el menú se modela como snapshot publicable
aunque hoy se sirva directo. Romper cualquiera de las tres convierte la migración en
un rediseño.

### Concurrencia: dónde están las costuras

`aceptar-pedido-online` escribe `estado = ACEPTADO` **sin lock** y recién
después llama a `materializarPedidoOnlineEnVenta`. Entre las dos escrituras hay
una ventana en la que el pedido está ACEPTADO y todavía sin `ventaId`, y un
`rechazar-pedido-online` de otro operador entra ahí: pasa el chequeo de estados
cancelables, no encuentra venta que revertir, y comitea `RECHAZADO`. Hasta que
se cerró (2026-08-25), el `save` final de la materialización pisaba ese rechazo
y el pedido resucitaba en `EN_PREPARACION` con venta viva y comanda impresa.

La materialización **relee el estado dentro de su transacción** justo antes de
escribir, y hace rollback si el pedido quedó `RECHAZADO`/`CANCELADO` o si otro
camino ya lo materializó. Si tocás ese camino, mantené la relectura: el objeto
`pedido` en memoria se cargó al abrir la transacción y no refleja lo que pasó
mientras tanto.

`avanzar-estado-pedido-online` tiene la otra costura: delega la transición al
módulo de delivery, que abre y comitea **su propia** transacción, y recién
después guarda el `PedidoOnline`. No son atómicas y no se pueden unificar sin
reescribir el módulo de delivery, así que la operación se hizo **reintentable**:
si el delivery ya está en el estado destino no se le vuelve a pedir la
transición (la rechazaría por inválida) y el handler sigue para poner el pedido
al día. El operador destraba un desfasaje repitiendo la acción.

### Dashboard de Zonas de Delivery (F7, 2026-11)

La pantalla de zonas dejó de ser una tabla: KPIs del período (hoy / 7 días / este mes, con
**Aplicar** y jornada comercial), alertas, mapa con todas las zonas y los pedidos web como puntos,
y tabla por zona con **los dos tipos de delivery**. Handler `get-dashboard-zonas-delivery`.

**A qué zona va cada envío** (`asignarEnviosAZonas`, `electron/utils/zonas-dashboard.utils.ts`):
- Web con zona → la del pedido (la que resolvió el pin), aunque la tarifa del delivery sea de otra.
  Zona que ya no existe (la FK no tiene constraint) → «Zona eliminada».
- Teléfono, o web sin zona (un retiro web convertido a delivery en el PdV) → la zona que tiene esa
  **tarifa del PdV**. Sin zona con esa tarifa → «Tarifa X · sin zona»; con varias (dato previo a la
  regla) → «Tarifa X · varias zonas», sin adivinar ni repartir. Sin tarifa → «Sin zona».
- Invariante testeada: cada envío cae en una sola fila, Σ filas = KPIs, y los KPIs = `kpisDelivery`
  de Reportes con el mismo filtro (ventas CONCLUIDAS, sin retiros, `SOLO_ENVIOS`).

**Decisiones del propietario (05/11):**
1. **La tarifa del PdV es EL precio de envío de la zona, obligatoria y una por zona.**
   `guardar-zona-delivery`: `tarifa_requerida` al crear o al sacársela, `tarifa_invalida` si no
   existe, `tarifa_en_uso` si ya la tiene otra zona. Sólo se controla cuando la tarifa **cambia**:
   dos zonas viejas que la compartían, o una vieja sin tarifa, se siguen pudiendo editar. La columna
   `tarifa` de la zona queda como respaldo de datos viejos (no se pide ni se muestra; aditivo, no
   se borra); `zonas.get` publica el precio que se cobra, no el crudo.
   Un guardado parcial conserva los campos que no vienen (antes reactivaba la zona y ponía orden y
   mínimo en 0).
2. **Lectura con `VENTAS_PDV`** (el permiso del menú); crear, editar, dibujar y eliminar siguen con
   `PEDIDOS_ONLINE_CONFIGURAR`, y la pantalla oculta esas acciones (`puedeConfigurar`).
3. **Puntos = pedidos web cobrados** (el mismo conjunto que la tabla), coordenadas redondeadas a 3
   decimales (~110 m), sin datos del cliente, tope 1000 con aviso. La zona del punto es la misma
   que cuenta la tabla.
4. **Colores**: variables del tema `--zona-1…8` (puntos de la tabla, claro y oscuro) y
   `--zona-mapa-*` (sobre los mosaicos, que son claros en los dos temas). Paleta categórica
   validada con la guía `dataviz`; contraste < 3:1 en algunos pasos, por eso la zona siempre lleva
   su nombre visible. Con más de 8 zonas el color se repite.

**Gotchas del motor (`reportes-delivery.helper.ts`):**
- `agrupar` deduplica sólo la cantidad de tickets (`COUNT(DISTINCT v.id)`); la plata y el envío
  suman filas. Por eso el pedido web se une por una **subconsulta deduplicada por venta**
  (`pedidos_online.venta_id` no es único: en la mesa varios pedidos comparten la venta).
- `agrupar`/`envioRecaudado` aceptan varias columnas de agrupación; la clave se arma en JS
  (`a|b|c`, '' para NULL) para no concatenar en SQL (`||` con un entero falla en Postgres).
- Mosaicos de **OpenStreetMap** (CARTO exige clave desde 2026-11): diálogo de zonas, dashboard y
  checkout de la tienda. Atribución visible; sin internet la pantalla avisa.

Tests: `test:dashboard-zonas` y `test:dashboard-zonas-pg` (misma suite contra una base Postgres
temporal que se crea y se borra; se saltea sin Postgres).

### Pago del pedido y moneda del menú (F8, 2026-11)

El pedido **registra cómo va a pagar el cliente; no cobra** (salvo uPay, que ya cobraba). El
cajero cobra en el PdV como siempre, con el cobro del delivery **precargado**.

- **Métodos al recibir / retirar** (`METODOS_AL_RECIBIR`: EFECTIVO, TARJETA_POS, QR, PIX,
  TRANSFERENCIA), con interruptores en «Config Tienda Online» (`tienda_online_config.metodos_pago`,
  JSON). Sin configurar o vacío = sólo efectivo, como antes. Online = uPay (`PagoModalidad.ONLINE`).
- **Efectivo**: moneda (cualquiera activa con cotización), «paga con» (`vuelto_para`, en esa moneda)
  que tiene que superar el total del servidor y no pasar de 100 veces el total, la cotización usada
  (`pago_cotizacion`, 4 decimales) y una observación (MAYÚSCULAS, 200). **Por detrás todo es
  guaraní; el vuelto va siempre en la principal.**
- **Conversión**: extranjera → principal = × `compraLocal` (la tasa a la que el local recibe esa
  moneda; buscada en los dos sentidos, `moneda.utils.ts`). La resuelve el servidor (`monedas.get`);
  la tienda no la reimplementa. El total en otra moneda se redondea hacia arriba a sus decimales,
  igual en tienda (`moneda-tienda.ts`) y servidor (`pago-pedido.utils.ts`).
- **Moneda del menú**: sólo visual (selector en la barra, aviso «precios aproximados»; el pipe
  `precio` recibe la moneda como argumento). Lo registrado (mis pedidos, pago) sigue en ₲.
- **Sugerencias de vuelto**: con los billetes de la moneda (`monedas_billetes`) que valen al menos
  el 10 % del total, el primer múltiplo que pasa el total; siempre mayores al total.
- **Lo que ve el local**: `resumenPago` («EFECTIVO · EN US$ · PAGA CON US$ 10,00 (≈ ₲ 60.000) ·
  VUELTO ₲ 15.000») en la bandeja, el recibo del panel de delivery y el ticket de delivery. Usa
  todas las monedas (`monedasParaResumen`): si se desactiva una, el pedido sigue diciendo con qué
  paga. Un pedido anterior a F8 muestra sólo el método.
- **Precarga del cobro**: agregar una línea en el cobro ya la guarda (`createPagoDetalle`), así que
  la precarga es de los **campos** (forma de pago, moneda, monto) y nunca guarda nada sola; sólo en
  la primera ronda. QR no tiene forma de pago propia en el PdV: se precarga TRANSFERENCIA si no
  existe una «QR».
- **Texto libre del cliente sin caracteres de control** (`recortar`, observación y
  `sanitizarParaTicket`): Postgres rechaza el NUL (el alta fallaba con 500) y la térmica toma
  ESC/GS como comandos.
- Pendientes: crédito y vinculación cuenta ↔ Cliente en F8b. («Mis pedidos» ya muestra el pago
  elegido desde F9.)

Tests: `test:pedidos-online-pago` (+ `-pg`), `test:storefront-vuelto`, F8 en
`test:tienda-online-migracion`.

### Detalle del pedido, cancelación y WhatsApp elegible (F9, 2026-11)

**Detalle** (`/pedido/:numero`, desde cada tarjeta de «Mis pedidos»): estado con pasos, ítems con
su personalización, entrega, pago elegido (F8), totales, número copiable; se refresca cada 12 s
mientras está en curso. **Qué botones hay lo decide el servidor** (`acciones` en `mapPedido`,
`electron/utils/pedido-acciones.utils.ts`); la tienda sólo los muestra y cada operación vuelve a
validar con un UPDATE condicionado.

- **Cancelar = siempre una solicitud** (`pedido.cancelacion.solicitar`, motivo opcional en
  MAYÚSCULAS sin caracteres de control): RECIBIDO/ACEPTADO/EN_PREPARACION/LISTO, sin otra
  pendiente, sin una ya rechazada, y no en una mesa con el pedido en la cuenta (eso se pide al
  mozo). Columnas `cancelacion_solicitada_en`, `cancelacion_motivo`, `cancelacion_respuesta`.
- **El local responde en la bandeja** (`resolver-cancelacion-pedido-online`, GESTIONAR; filtro
  «Piden cancelar»; suma al contador del badge). **Aprobar** pasa por `cancelarPedido`, el MISMO
  camino que el rechazo (reversa de la venta, permiso de cobrado, devolución uPay) y termina en
  **CANCELADO** (lo pidió el cliente; RECHAZADO = lo decidió el local). **No se puede cancelar**:
  se guarda la respuesta, el cliente la ve y no puede volver a pedirlo (para eso, el teléfono).
- **Modificar** (excepción decidida por el propietario): cancela **al instante** sólo si está
  RECIBIDO, sin venta, sin cobro online PAGADO/PENDIENTE y sin solicitud pendiente; no en mesa.
  Motivo «MODIFICADO POR EL CLIENTE». La tienda rearma el carrito con esos productos.
- **Repetir**: `core/repetir-pedido.ts` rearma las líneas del snapshot de cada ítem (que ahora
  guarda también `opcion.recetaId`; `mapPedido` manda `productoId`/`presentacionId`) contra la
  carta **vigente**: lo que ya no se vende no vuelve y se avisa en el carrito; el precio es el de
  hoy. Un pedido viejo sin receta con dos variaciones posibles no se adivina: se avisa.
- **Compartir** (`navigator.share` o `wa.me/?text=`): número, comercio, estado, productos y
  total; sin dirección ni teléfono. **Llamar / escribir al local** con
  `tienda_online_config.telefono_contacto` (validado: dígitos, espacios, + y guiones).
- **Carrera con la materialización** (auditoría A1): `materializarPedidoOnlineEnVenta` ahora fija
  `venta_id` con un UPDATE condicionado (`venta_id IS NULL AND estado NOT IN (RECHAZADO,
  CANCELADO)`); si el cliente canceló en el medio, la transacción se deshace y no queda una venta
  suelta.
- **Topes**: 20 acciones por cuenta y 60 por IP por hora (`accionClientePermitida`).
- **Dónde lo ve el personal**: la bandeja y también la cola «Pedidos de la web» del diálogo de
  delivery (con «PIDIÓ CANCELAR» y los botones CANCELAR PEDIDO / NO SE PUEDE en lugar de
  ACEPTAR/RECHAZAR). El contador del badge es una sola consulta (un RECIBIDO que pide cancelar
  cuenta uno). **El badge del PdV leía `res.total`, que nunca existió**: estuvo siempre en 0 hasta
  F9 (ahora lee `pendientes`).
- **Solicitud que se queda sin responder**: si el pedido pasa a EN_CAMINO/ENTREGADO (bandeja o
  sincronización con el delivery), `cierreSolicitudAlSalir` la cierra con «EL PEDIDO YA HABÍA
  SALIDO»; si no, el cliente quedaba «esperando respuesta» para siempre.
- Tras un «no» del local tampoco se puede «Modificar» (sería cancelarlo igual).
- El invitado de mesa (sin cuenta) ve su pedido pero sin acciones.

**WhatsApp elegible** (`tienda_online_config.whatsapp_proveedor` = META | EVOLUTION): el código de
ingreso sale por Meta Cloud (plantilla) o por **el número del local vía Evolution API**
(`POST {url}/message/sendText/{instancia}`, encabezado `apikey`, número `595…`). Evolution **no se
configura dos veces**: usa la de «Configuración › Notificaciones» (`configuracion_notificaciones`
+ `getEvolutionApiKey`), releída como mucho cada 30 s en las llamadas públicas
(`refrescarCredencialesWhatsapp`, lectura compartida; un error deja las credenciales que había) y
siempre en la pantalla de config y en «Probar envío». Si el
elegido no está cargado sale por el otro; un **error** de envío no cae al otro (serían dos
códigos). La clave nunca aparece en errores. Google ya verificaba de verdad (tokeninfo + `aud`);
Client ID cargado y probado en la base de copia el 06/11 (falta producción). Apple: no por ahora
(decisión 05/11).

**Teléfono de contacto (06/11).** Quien entra con Google o email no tiene `telefono` y el pedido
llegaba sin cómo llamarlo. Ahora el checkout lo exige (no en mesa) con el aviso «te mandamos los
avisos por WhatsApp y el repartidor te puede llamar o escribir», y `pedido.crear` responde
`falta_telefono` / `telefono_invalido` (8 a 15 dígitos). Se guarda en
`cuentas_cliente.telefono_contacto` (migración `TiendaTelefonoContactoCuenta`) y en
`pedidos_online.telefono_cliente`; la próxima vez viene precargado y se edita en «Mi cuenta»
(`auth.perfil.update` → `telefonoContacto`). ⚠️ **Nunca en `telefono`**: ese es el de ingreso por
código (único). Sin verificar, anotar el número ajeno ahí daría acceso a la cuenta de esa persona.
Cubierto en `test:pedidos-online` (bloque 24b) y `test:tienda-online-migracion`.

Tests: `test:pedidos-online-detalle` (+ `-pg`), `test:whatsapp-proveedores`,
`test:storefront-detalle`, F9 en `test:tienda-online-migracion`.

### Dos pantallas, un pedido: atención en el diálogo de delivery (F10, 2026-11)

**Decisión del propietario (2026-11-06):** la pantalla de **atención** de los pedidos web es la
cola del **diálogo de delivery del PdV** (`shared/components/delivery-dialog`). La **bandeja**
(`pages/ventas/pedidos-online/list-pedidos-online`) sigue viva como **panel de observación y
acción**: historial, filtros, mesa QR y actuar sin entrar al PdV.

⚠️ **Regla: todo cambio en el flujo de atención se hace en LAS DOS pantallas.** Una acción, un
estado o un aviso que aparece en una y no en la otra es exactamente el desfase que motivó F10
(el cajero veía el pedido en un lugar y no podía hacer nada con él en el otro). Al tocar
cualquiera de las dos, revisar la otra en el mismo PR. Los dos componentes lo dicen en su
cabecera.

Qué comparten (para no duplicar reglas):
- **Qué espera a alguien:** `motivoAtencion()` y `WHERE_ATENCION` en `electron/utils/pedido-acciones.utils.ts`
  — `CANCELACION` > `NUEVO` > `SIN_COCINA` > `DEVOLVER`, una sola por pedido. Lo usan el filtro
  `get-pedidos-online-admin({ atencion: true })` (la cola del diálogo), el `motivoAtencion` de
  cada pedido y `contar-pedidos-online-pendientes`. Un test (`[K]` del e2e de detalle) verifica
  que el WHERE y la función digan lo mismo.
- **Contador del PdV:** `pendientes` (nuevos + piden cancelar + sin cocina) hace sonar el aviso;
  `total` (suma las devoluciones de uPay) es el número del badge. Antes contaba todo ACEPTADO
  aunque ya estuviera en cocina.
- **Un solo número:** el pedido web se nombra con su **PO-…** (el que ve el cliente) en la lista
  de delivery (columna PEDIDO), en el comprobante del diálogo y en el ticket impreso
  («PEDIDO WEB PO-000005» y debajo «DELIVERY N° 8 · VENTA #14»). La bandeja muestra a su vez
  «Delivery N° 8 · Venta #14». `delivery-listar-pdv` trae `pedidoWeb` (`resumenPedidoWeb()`:
  sólo número, estado, pago online y cancelación — nada del cliente).

Qué hace la cola del diálogo, por sección: **PIDEN CANCELAR** (cancelar / no se puede; también
desde el footer con la fila seleccionada), **NUEVOS** (aceptar / rechazar), **ACEPTADOS SIN ENVIAR
A COCINA** (enviar a cocina con la caja de este PdV / rechazar), **DEVOLVER PAGO EN UPAY** (ya
devolví). Cancelar desde el footer un pedido pagado online avisa que queda para devolver.

**Mesa QR queda afuera a propósito:** su aprobación es habilitar la mesa en el PdV y después va
sola a cocina (ver «Canal MESA_QR»). El recovery de una mesa sin venta sigue en la bandeja. Idea
del propietario para más adelante: que los pedidos pasen solos a cocina con reglas de cuidado
para casos especiales.

**Auditoría post-F10 (2026-11-06).** Pedido, venta y delivery terminan juntos por todas las
puertas: rechazo/cancelación aprobada (`cancelarPedido`), `delivery-cancelar`, y la venta
cancelada desde el PdV/historial (`updateVenta` → CANCELADA cancela su delivery). Un delivery
sobre una venta CANCELADA no avanza (`VENTA_CANCELADA`), no se cobra, y la venta de un pedido web
cancelado no se rehabilita (`VENTA_DE_PEDIDO_CANCELADO`). `avanzar-estado-pedido-online` es un
UPDATE condicionado (no revive un pedido cancelado en el medio). Los textos de error de las dos
pantallas salen de `src/app/shared/utils/pedido-online-errores.util.ts`. Flujo completo cubierto por
`test:pedidos-online-atencion-flujo` (+`-pg`).

**Qué pasa con lo cobrado online al cancelar (2026-11-06, decisión del propietario).** Antes
toda cancelación dejaba el pago «a devolver». Ahora quien cancela elige, con el mismo diálogo en
las tres puertas (`DecisionPagoOnlineDialogComponent` + `DecisionPagoOnlineService`):

| Decisión (`DecisionPagoOnline`) | `estado_pago` | Motivo | Aviso al personal |
|---|---|---|---|
| `DEVOLVER` (default, y lo que pasa si no viene nada) | `REEMBOLSO_PENDIENTE` → cola DEVOLVER | — | sí (`avisarReembolso`) |
| `YA_DEVUELTO` | `DEVUELTO` | — | no |
| `NO_ENTRO` | `NO_ACREDITADO` | obligatorio | sí |
| `NO_SE_DEVUELVE` | `RETENIDO` | obligatorio | sí |

- Viaja como argumento extra de `rechazar-pedido-online`, `resolver-cancelacion-pedido-online` y
  `delivery-cancelar`, y como `__decisionPagoOnline` en el payload de `updateVenta` (historial,
  últimas ventas, PdV). Lo valida `electron/utils/decision-pago-online.utils.ts`.
- Cada decisión queda en `pagos_online_eventos` (`DECISION_PAGO` / `REEMBOLSO` / `DEVUELTO`) con
  motivo y `usuarioId`, y avisa **después del commit** (`registrarDecisionPago[s]`). Las tres
  puertas avisan igual (antes solo la bandeja).
- Cancelar desde el historial una venta **CONCLUIDA** también resuelve el pago de su pedido
  entregado (`pagoDeEntregados`); el pedido sigue ENTREGADO.
- Una devolución pendiente se cierra con `resolver-pago-pedido-online` (YA_DEVUELTO / NO_ENTRO /
  NO_SE_DEVUELVE; condicionado a `REEMBOLSO_PENDIENTE`). Botón «RESOLVER DEVOLUCIÓN» / «Resolver
  devolución» en las dos pantallas. `marcar-pago-devuelto-pedido-online` sigue para llamadores viejos.
- `pedidos-online-pagados-de-venta` dice antes de cancelar una venta si hay que preguntar.
- `verificarPagoPedido` no vuelve a consultar uPay sobre `NO_ACREDITADO`/`RETENIDO`.

Pendiente, en **rama aparte** (decisión del propietario): carrera cobro ↔ cancelación en
Postgres — `updateVenta` lee el estado sin lock y guarda la entidad entera (igual `cobrar-credito`).
Toca el núcleo del cobro: probar cobrando y facturando de verdad antes del merge.

Falso positivo de la auditoría: «`delivery-convertir-modo` no actualiza `tipo_pedido`». Sí lo hace
desde f826c761 (y `test:delivery-conversion` lo cubre).

### Pago online con proveedores intercambiables (2026-11, PLAN-tienda-pagos-proveedores)

uPay se bajó (intervención de Ueno, nov. 2026). El pago online ya no está escrito para uPay:
`electron/services/pagos-online/pagos-online.service.ts` es el **núcleo común** (estados,
pago tardío, devoluciones, avisos, eventos) y cada proveedor es un módulo en
`electron/services/pagos-online/proveedores/` que cumple `ProveedorPagoOnline` (`tipos.ts`):
`credenciales`, `iniciar`, `consultar`, `probarConexion` y opcionales `procesarAviso`, `devolver`,
`datosPortal`. **Sumar un proveedor = escribir su módulo + agregarlo a `PROVEEDORES` en
`index.ts`** (+ su forma de pago y su id en `METODOS_PAGO_ONLINE`).

- **Qué proveedor:** `tienda_online_config.pago_proveedor` (vacío = UPAY) cobra los pedidos
  NUEVOS. Un pedido se cobra con su `metodoPago` y se consulta/devuelve con su `pago_proveedor`:
  cambiar el activo no rompe los que están en curso. «Pagó online» = `esMetodoPagoOnline(m)` o
  `pagoModalidad = 'ONLINE'`, nunca `=== 'UPAY'`.
- **Config:** cada proveedor declara `campos`; la pantalla y el guardado salen de esa lista. No
  secretos en `pago_config_json`, secretos en el almacén seguro (`tienda-pago-<prov>-<clave>`).
  uPay sigue con sus columnas `upay_*` y su bloque propio.
- **Bancard vPOS** (`bancard.proveedor.ts`, API 0.3): `single_buy` firmado con md5 de la clave
  privada; el formulario de la tarjeta se arma en `/tienda/pago/<numero>` con
  `bancard-checkout-4.0.0.js` (solo de sus hosts). `shop_process_id = pedido.id * 100 + intento`.
  Confirmación por **dos caminos**: aviso firmado a `POST /pub/pagos/bancard/aviso` (fuera de
  /pub/rpc; la firma la verifica el proveedor) y consulta `single_buy/confirmations` del job. Sin
  pago y vencida +30 min → EXPIRADO. Prueba `https://vpos.infonet.com.py:8888`, producción sin puerto.
- **Devolución automática** (`pago_devolucion_automatica`, apagada): «Hay que devolverlo» y el
  pago tardío anulan por API (`rollback`) después del commit; si no se puede, cola DEVOLVER.
- Tests: `test:pagos-bancard` (simulador, SQLite y `TIENDA_PG`), `test:pagos-online` (uPay +
  registro), `test:tienda-online-migracion`.
- **Pendiente:** validar contra el staging de Bancard con claves reales y certificar (Bancard la
  exige antes de habilitar producción). Antes del merge, cobrar de verdad en prueba.

### Varios proveedores a la vez + Pix con IC Pay (2026-11, PLAN-tienda-pagos-multi-icpay)

- **Varios prendidos:** `tienda_online_config.pago_proveedores` (JSON `["BANCARD","ICPAY"]`) manda;
  vacía/NULL = el único `pago_proveedor` de antes. `proveedoresActivos(cfg)` /
  `proveedoresListos(ds, cfg)` en el núcleo; la tienda los recibe en `tienda.config` →
  `pagoOnlineProveedores [{id, etiqueta, medio}]` y el cliente elige (`metodoPago` = id).
  `pedido.crear` cobra con el elegido si está listo; si no, con el primero listo.
- **Cambiar de medio:** `iniciarPagoPedido(…, { nuevoIntento, proveedor })` solo tras FALLIDO y a
  un proveedor listo: el claim del intento cambia `metodo_pago` y `pago_proveedor`.
- **Modo QR** (tercer `InicioCobro`): `{ tipo: 'QR', qr: { payload, moneda, monto, expiraEn }, datos }`.
  `datos` va a `pedidos_online.pago_datos_json` (select:false) y vuelve en `CobroGuardado.datos`
  para verificar el monto; `pago_checkout_url = 'qr:<sesión>'`. La imagen del QR la arma
  `iniciar-pago-pedido-online` con `qrcode` (servidor), la tienda no carga nada de terceros.
- **IC Pay** (`icpay.proveedor.ts` + `icpay-auth.ts`): `x-api-key` + JWT del sign-in (email y
  contraseña; refresh antes de 5 min del vencimiento; 401 → sign-in y un reintento;
  `challengeName` → `icpay_mfa`). Cobro: `GET /quote PYG→USD (payment_order)` → USD redondeado
  hacia arriba → `POST /payment/order {amount USD, currency BRL}` con `Idempotency-Key` = clave
  del intento. **Sin webhook de órdenes** (solo de payouts) y **sin devolución por API**: la
  verdad sale de `GET /payment/order/{id}`. PAGADO solo con `completed` + mismo id + USD igual +
  BRL; `underpaid/duplicated/under_dispute/refunded` → INCONSISTENTE. Forma de pago `PIX ONLINE`.
- **Gotchas reales:** la API key se copia con «x-api-key: » adelante y la URL con `/api/v1`
  (se normalizan); **staging genera QR Pix reales pero no recibe la confirmación** (2026-11-09:
  R$ 1,01 pagado, orden en `pending`). El espejo apaga `pagoOnlineActivo` al arrancar salvo
  `ESPEJO_PAGO_ONLINE=1`.
- Tests: `test:pagos-icpay` (simulador, SQLite y `TIENDA_PG`). Runbook:
  `docs/runbooks/RUNBOOK-TIENDA-PAGO-PIX-ICPAY.md`; checklist §16.

### Cuenta web ↔ Cliente (F8b fase 1, 2026-11, PLAN-tienda-f8b-credito)

- **Vínculo manual, nunca automático.** `cuentas_cliente.cliente_id` lo escribe solo
  `vincular-cuenta-tienda` (`electron/handlers/cuentas-tienda.handler.ts`), con
  `CLIENTES_GESTIONAR`. Ver con `CLIENTES_VER` (muestra teléfonos y correos).
- **Un cliente, una cuenta web**: índice único parcial `UQ_cuentas_cliente_cliente`. Cambiar de
  cliente = desvincular (con motivo) + vincular: dos registros.
- **Historial** en `cuentas_cliente_vinculos` (VINCULAR / DESVINCULAR, `created_by`, nota o
  motivo en mayúsculas). No se borra. El vínculo vigente lleva además `vinculado_por` /
  `vinculado_en` en la cuenta.
- **El pedido fija su cliente al crearse** (`pedidos_online.cliente_id`, en `crear-pedido-online`)
  y `materializarPedidoOnlineEnVenta` pone `venta.cliente` desde ahí. Desvincular después no cambia
  pedidos viejos. MESA_QR no lleva cliente (venta compartida).
- `mapCuenta` (API pública) **ya no devuelve `clienteId`**: el id interno no sale a la web.
- Pantalla: Ventas → Tienda online → **Cuentas web** (`list-cuentas-tienda`); la ficha del cliente
  muestra «Cuenta web: …».
- **Operación por agentes:** `docs/runbooks/RUNBOOK-TIENDA-VINCULAR-CUENTAS.md` (canales,
  errores, qué cuenta como verificación, qué no puede hacer un agente).
- Tests: `test:tienda-vinculacion` (+ `-pg`), bloque «Vínculo» de `test:tienda-online-migracion`.
- **Fase 2, compra a cuenta** (`electron/utils/credito-tienda.utils.ts`):
  - Método `CREDITO`, modalidad `A_CUENTA`. La tienda lo ofrece con `CREDITO` dentro de
    `metodos_pago` (la API lo expone aparte: `creditoTienda` en admin, `compraACuenta` en la
    pública; `metodosAlRecibir` lo excluye). `pub-cliente-me` devuelve `credito: { disponible,
    sinTope } | null`.
  - Requisitos al crear: cuenta vinculada + cliente activo con `credito` + identidad verificada
    (`identidadVerificada`). Disponible = límite − saldo − `reservadoWeb` (pedidos CREDITO
    RECIBIDO/ACEPTADO sin venta). Límite duro. Guardado bajo `withClienteLock`.
  - **Al materializar** (`cargarDeudaPedidoACuenta`, misma tx que la venta, lock del cliente +
    FOR UPDATE en Postgres): Pago ABIERTO + detalle `CREDITO`, CPC `CREDITO_VENTA` de 1 cuota a
    fin de mes, MovimientoCliente CARGO, `ajustarSaldoCliente`. Revalida crédito y disponible.
  - Cancelar → `cancelarVentaCompletaEnTx` revierte CPC + saldo. `cobrar-venta-credito` rechaza
    una venta que ya tiene CPC activa.
  - Tests: `test:tienda-credito` (+ `-pg`), incluye dos pedidos simultáneos.

### Lo que sigue pendiente

- ~~El cliente no puede cancelar su pedido.~~ Hecho en F9 (solicitud que aprueba el local).
- **No hay aviso al cliente por WhatsApp**; el seguimiento es por poll.
- ~~`CuentaCliente` **nunca se vincula** al `Cliente` interno.~~ Vínculo manual hecho en F8b
  fase 1 (ver «Cuenta web ↔ Cliente»). Crédito y CPC desde la tienda siguen pendientes (fase 2).
  Antes: sin crédito, sin CPC,
  sin dashboard. Y el storefront no pide RUC en ningún lado. **El crédito en la tienda
  y esa vinculación quedaron para F8b** (decisión del propietario, 05/11): manual, con
  permiso de clientes y registro de quién vinculó; nunca automática (riesgo de fraude).
- `BANCARD`/`PAGOPAR` y `CanalPedidoOnline.WHATSAPP` siguen declarados sin
  implementación. ~~«El pago es efectivo contra entrega y es una decisión cerrada.»~~
  **Reabierta y cambiada en F8 (05/11):** tarjeta online por uPay (F4) y, al recibir o
  retirar, los métodos que habilita el local (ver «Pago del pedido (F8)»).
- Falta **pantalla de curación de la carta**, y no es sólo una pantalla que falta:
  la carta online es **un espejo del inventario con un filtro de visibilidad**.
  `menu.page.ts` toma `categoriaId` directo del producto, así que las categorías
  que ve el cliente son las `Familia`/`Subfamilia` internas — «BEBIDAS» termina
  siendo el inventario alfabético del bar (shots sueltos, chopps y gaseosas
  mezclados). Un toggle masivo no lo arregla: hace falta una **categorización
  propia de la tienda** (un `categoriaOnline` con 5-8 valores curados) además de
  la grilla con publicar/pausar en lote, orden propio e imagen. Y publicar hoy es
  un toggle enterrado en el form de cada producto
  (`producto-informacion-general.component.html`): armar el menú son 148
  formularios. De 218 productos de producción **sólo 4 tienen imagen**, así que el
  cuello real es contenido, no código.
- **`horariosJson` no tiene UI.** El switch maestro `activa` es lo único que se
  puede tocar; los horarios quedan como dato muerto hasta que exista la pantalla.
- **La tarifa es plana por zona y es una decisión, no una carencia**: cotizar por
  distancia recorrida no mueve la aguja en una ciudad de este tamaño.
- Sin índice en `pedidos_online.cuenta_cliente_id`, sin único en
  `cuentas_cliente.email`, y `presentacion.activo` no se filtra en el menú.
- **`siguienteNumero` es `count()+1` con un retry que se traga *cualquier* error
  seis veces** (`pedidos-online-pedidos.handler.ts`), no sólo la colisión del
  índice único. El índice único evita el número duplicado; el retry ciego puede
  esconder otra falla.
- **Diseñador de zonas (F7, 2026-11):** una zona puede tener **varias áreas** con
  el mismo precio (se guarda `Polygon` con una, `MultiPolygon` con varias; el
  servidor ya resolvía los dos). Vértices visibles, arrastrables, se destacan al
  pasar el mouse y muestran «×» para borrarlos; clic sobre un borde inserta un
  punto en ese lado. Antes el diseñador leía sólo la primera área y al guardar
  borraba las demás. Geometría pura y testeada en
  `pages/ventas/pedidos-online/zona-geometria.ts` (`test:zonas-geometria`).
  Pendiente: **un polígono que se cruza a sí mismo no se detecta ni se avisa** —
  con la regla par-impar queda una zona muerta que el dueño no ve en el mapa.
- **Accesibilidad del storefront:** prácticamente cero `alt` en imágenes y dos
  `aria-label` en todo el proyecto.
- **Nominatim se llama sin identificar** desde `checkout.page.ts`. Su política es
  1 req/s con `User-Agent` con contacto; sin eso el bloqueo es por IP — el mismo
  problema que ya se resolvió para MusicBrainz.

**Archivos clave:** `entities/pedidos-online/*`, `electron/utils/geo.utils.ts`, `electron/utils/delivery-alta.utils.ts`, `src/app/pages/ventas/pedidos-online/mapa-zonas-dialog/`, `src/app/shared/components/delivery-dialog/`, `electron/handlers/pedidos-online*.handler.ts` (5), `electron/server/public-routes.ts` + `server.ts`, `electron/utils/customer-jwt.utils.ts` + `whatsapp-sender.ts`, `main.ts` (storefrontRoot `:225-234`, `startServer` `:246`), `electron/utils/register-all-handlers.ts:178-183`, `pages/ventas/pedidos-online/list-pedidos-online.component.ts`, `projects/storefront/src/app/`.

---

## Canal MESA_QR (pedido en mesa por autoservicio)

> Implementado 2026-07, **mergeado a `develop`** (PRs #211 y #212, merge `c29521b`); fases F1–F5 + F3b + F2b completas. El cliente se sienta, escanea un **QR estático de la mesa**, se identifica liviano (solo nombre) y pide desde el celular. El **pago es siempre en la caja física** (sin pasarela online). El pedido se **materializa automáticamente en la venta abierta de la mesa** → cocina (KDS).

**Modelo de seguridad (3 capas):**
1. **QR estático por mesa** con **token opaco** (`PdvMesa.qrToken`, UUID aleatorio, nunca el número). Lámina imprimible por mesa.
2. **Habilitación del cajero** (`PdvMesa.autoservicioActivo`): la mesa solo acepta pedidos si el cajero la habilitó. Corta el ataque de escanear una foto del QR desde afuera.
3. **Validación de red LAN** (`TiendaOnlineConfig.requiereLanMesa` + `rangoLanMesa`): el pedido debe venir de una IP permitida. ⚠️ Detrás del reverse proxy en la nube, los clientes en la WiFi del local egresan por la **IP pública del local** → `rangoLanMesa` debe contener esa IP pública (no un rango privado). Requiere `TRUST_PROXY` en el server para leer `X-Forwarded-For`. Util `electron/utils/ip-lan.util.ts` (`ipEnRangosLan`). Si la topología no expone IPs útiles, poner `requiereLanMesa=false` y confiar en el gate del cajero.

**Datos** (F1a, migración `1785082533104-AddMesaQrAutoservicio`): `PdvMesa.qrToken` (único) + `autoservicioActivo`; `TiendaOnlineConfig.permiteMesa` + `requiereLanMesa` + `rangoLanMesa`.

**Backend:**
- `mesa-qr.handler.ts` (F1b, `ensurePermission('VENTAS_PDV')`): `generar-qr-mesa(mesaId,{baseUrl?,rotar?})` (asegura/rota token + genera imagen QR con la lib `qrcode`, apunta a `<baseUrl>/tienda?mesa=<token>`), `get-qr-mesas({baseUrl?})` (todas las mesas activas, para la lámina), `set-autoservicio-mesa(mesaId,activo)` (gate del cajero).
- **Puente** (F2) `materializarPedidoOnlineEnVenta(dataSource, pedidoId, opts?, userId?)` — función **module-level exportada en `ventas.handler.ts`** (sin `ensurePermission`, gateada por la validación de mesa; el ipc handler `materializar-pedido-online-en-venta` la envuelve con permiso). Resuelve/abre la Venta ABIERTA de la mesa (`comanda IsNull`) o la crea con la caja abierta + marca la mesa OCUPADO; vuelca cada `PedidoOnlineItem` como `VentaItem` (separando `precioVentaUnitario` y `precioAdicionales` porque el pedido congela `precioUnitario = base + adicionales`); mapea sabores (pizza), adicionales y **observaciones/nota libre** inline; escribe en transacción y dispara los hooks KDS/impresión **post-commit**. Idempotente por `pedido.ventaId`. Las observaciones predefinidas se resuelven por **texto contra el catálogo `Observacion`** (descripcion única); la nota libre y las no matcheadas se cuelgan de un **sentinel `'NOTA DEL CLIENTE'`** (find-or-create) vía `observacionLibre`, así la cocina las ve. Modificaciones de ingredientes no se capturan en pedidos online.
- **`crear-pedido-online`** rama MESA_QR (F3): invitado permitido (nombre obligatorio, `customerId` null OK), resuelve la mesa por `data.mesaToken`, valida `permiteMesa` + `activo` + `autoservicioActivo` + IP LAN, `canalOrigen=QR_MESA`, pago EFECTIVO, y **auto-materializa best-effort** al crear (si no hay caja abierta, queda para la bandeja — nunca falla el pedido).
- `get-mesa-online-por-token` (público): el storefront resuelve nº de mesa + si está habilitada.
- **`optionalAuth`** en `public-routes` (`pedido.crear`): resuelve el cliente si viene token pero no rechaza (MESA_QR admite invitado); `mesa.get` es público sin auth.

**Frontend:**
- **PdV** — `mesa-selection-dialog` (F5): indicador de "autoatención QR en curso" (borde celeste + icono de celular) + toggle por mesa (`set-autoservicio-mesa`, el gate del cajero). Pantalla **"QR de Mesas"** (`pages/ventas/pedidos-online/mesas-qr/`, menú Ventas) con la lámina imprimible.
- **Storefront** (F4) — `MesaService` captura el token de `/tienda?mesa=<token>` (o sessionStorage) y resuelve `mesa.get`; banner "Estás en la Mesa N"; el checkout en modo mesa pide nombre, sin dirección/mapa/login, total sin envío, y envía `pedido.crear` con `tipoPedido=MESA_QR` + `mesaToken` + `nombreCliente`.

**Config UI:** los flags `permiteMesa` / `requiereLanMesa` / `rangoLanMesa` se editan desde *Config Tienda Online* (sección "Pedidos en mesa (QR)"). `requiereLanMesa` se apaga en desarrollo. **Todas las fases (F1–F5 + F3b + F2b) están implementadas y mergeadas a `develop`.**

## Canal TOTEM (tótem de autoatención en el local)

> Implementado 2026-12 (planes `docs/planes/PLAN-totem-autoatencion.md` y `PLAN-totem-fase2.md`). Rama `bot/ceo-frc-gourmet/feat-totem-sobre-tienda`, montada sobre la tienda nueva (#370 → #372 → #373): **se mergea después de la tienda**. El pago en el mismo tótem (tarjeta/QR) **no está**: depende del POS integrado (#376) y queda para otra entrega. Todo viene apagado.

**Qué es:** un aparato fijo del local (pantalla táctil con Chrome en modo kiosco) que abre el storefront con `/tienda?totem=<token>`. El cliente pide sin cuenta, con su nombre (y RUC/razón social si quiere factura), recibe un **turno** en pantalla y en el ticket, y **paga en la caja**.

**Datos** (migraciones `1795400000000-TotemAutoatencion` y `1795500000000-TotemFase2`, idempotentes, con `down`):
- Tabla `totems` (`Totem`): `nombre`, `token` y `token_llamador` (opacos, únicos, se rotan con `rotar-token-totem`), `activo`, `dispositivo_id` (**obligatorio**: la caja abierta de ese dispositivo es donde se cobra y materializa), `printer_id`, `consumo_local` / `para_llevar`, `cocina_sin_cobrar` (default false), `minutos_expira` (default 30), `idiomas` (csv de `es`,`pt`,`en`).
- `PedidoOnline`: `totem_id`, `turno`, `fecha_turno` (turno correlativo por tótem y día), `consumo`, `ruc`, `razon_social`, `clave_idempotencia`.
- `TiendaOnlineConfig`: `permite_totem`, `totem_sugeridos` (JSON, hasta 6 productos), `ocultar_sin_stock`, `listo_desde_kds`.
- Enums: `TipoPedidoOnline.TOTEM`, `CanalPedidoOnline.TOTEM`. Ticket del diseñador: documento `PEDIDO_TOTEM`.

**Backend:**
- `totem.handler.ts`: `prepararPedidoTotem` (token, IP de la red local, idempotencia, disponibilidad, nombre/RUC), `siguienteTurno`, `armarTicketTotem` / `imprimirTicketTotem`, worker de vencidos (`expirarPedidosTotem`: cancela los RECIBIDO sin cobrar pasado `minutos_expira`), `sugeridosTotem`, `pedidosTotemPorCobrar`. IPC: `get-totem-por-cobrar`, `get-totems`, `guardar-totem`, `rotar-token-totem`, `reimprimir-ticket-totem`, `get-totem-online-por-token`, `get-totem-llamador`. Públicas: `totem.get`, `totem.llamador`; el pedido va por `pedido.crear` con `tipoPedido: 'TOTEM'` + `totemToken` + `claveIdempotencia`.
- `crear-pedido-online` rama TOTEM: rechaza pago online y a cuenta (`metodo_pago_no_disponible`), `metodoPago = EFECTIVO`, `canalOrigen = TOTEM`, `nombreCliente = "T<turno> · <nombre>"` (así la caja lo encuentra por número), entra **siempre RECIBIDO** (ignora `aceptacionAutomatica`). Solo con `cocinaSinCobrar` se materializa al crear, en la caja del tótem.
- `pedido-online-materializable.ts`: un TOTEM RECIBIDO es materializable sin aceptación previa.
- Con `ocultar_sin_stock`: la carta marca `agotado` en reventa con control de stock (`stock-disponible.utils.ts`; elaborados y combos nunca) y `crear-pedido-online` rechaza si lo pedido supera el stock, sumando por producto y multiplicando por la `cantidad` de la presentación (lee `opcion.presentacionId` de la tienda nueva o `presentacionId` del shape viejo). El stock no se reserva.
- Con `listo_desde_kds`: el pedido pasa solo a LISTO cuando cocina termina todo en el KDS.

**Flujo en el local:** pedido en el tótem → bandeja de Pedidos Online, filtro «Tótem por cobrar» («T5 · Nombre») → la caja lo **acepta pasando su `cajaId`** (sin caja abierta: `sin_caja`) y recién ahí va a cocina → se cobra y factura en Retiros en curso → LISTO aparece en el **llamador** (`/tienda/llamador?llamador=<token_llamador>`) → ENTREGADO lo saca.

**Gotchas:**
- `ipValidaParaTotem` **rechaza `127.x` y `::1`** a propósito: el tótem se abre por la IP de la red del local, no por `localhost` ni por app.frc-gourmet.com. Para probar en la vista, pegarle a la IP del contenedor.
- La cajera debe aceptar cuando el cliente está en la caja: si acepta y el cliente se va, la comida queda hecha sin cobrar.
- Antes de prender `ocultar_sin_stock`, cargar el stock de las bebidas (en la copia de Don Franco salían 118 productos agotados).
- El storefront guarda el modo tótem en el navegador: un navegador que abrió `?totem=` sigue en modo tótem (es el comportamiento buscado para el kiosco).

**Admin:** página **Tótems de autoatención** (Pedidos Online, permiso `PEDIDOS_ONLINE_CONFIGURAR`) y sección del tótem en *Config Tienda Online* (permitir tótem, sugeridos, ocultar sin stock, LISTO desde KDS). Pruebas: `test:totem`, `test:totem-i18n`.
