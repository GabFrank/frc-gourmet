# PLAN — Tótem de autoatención (fase 1: paga en caja con número)

Fecha: 09/12/2026 · Autor: CEO FRC Gourmet · Decisión del propietario (09/12): «Fase 1 paga en caja con número; POS integrado después».

## 1. Problema
Don Franco quiere un tótem de autoatención en el local. La tienda online (`projects/storefront`, servida en `/tienda/`) y el modo mesa (MESA_QR) ya cubren carta, adicionales, combos, pizzas, pedido invitado con nombre y envío automático a cocina. Le falta lo propio de un tótem público:
- No existe un canal para un aparato fijo: PICKUP exige cuenta con OTP; MESA_QR exige una mesa.
- El carrito vive en `localStorage` (`frc_sf_cart`) y no hay reinicio por inactividad: el próximo cliente vería el pedido del anterior.
- No hay pantalla de bienvenida, ni ticket impreso con número, ni pantalla de llamado.
- La materialización busca «la única caja abierta»: con 0 o 2+ cajas el pedido queda trabado sin aviso al cliente.
- `mensajeError` muestra códigos crudos (`producto_no_disponible:Milanesa`).
- La UI está pensada para celular (botones chicos, menú de cuenta, mapa).

Referencias de buenas prácticas (investigación 09/12): reinicio por inactividad 60–120 s con aviso ~20 s y «Sigo acá»; borrar todo al reiniciar; sin registro obligatorio; número de pedido en pantalla + ticket; botones ≥ 44 px; mensajes sin códigos; probar en el hardware real.

## 2. Alcance (fase 1)
Incluye: canal TOTEM, administración de tótems, modo tótem en el storefront, reinicio por inactividad, ticket con número de turno, pantalla de llamado, RUC opcional, caja asignada, mensajes de error claros.
No incluye (fase 2): pago con POS/QR en el tótem (depende de #376/#370), sugerencias de venta, ocultar por stock real, otros idiomas, paso automático a LISTO desde el KDS.

## 3. Cambios

### 3.1 Base de datos (migración aditiva, sin tocar datos existentes)
- Tabla nueva `totems`: `id`, `nombre`, `token` varchar(64) único (opaco, `randomBytes(24).base64url`, igual que `pdv_mesas.qr_token`), `activo` bool, `caja_id` int nullable (FK `cajas`, la caja donde se materializa y cobra), `impresora_id` int nullable (FK impresoras: donde sale el ticket del cliente), `consumo_local` bool default true, `para_llevar` bool default true, campos de auditoría de `BaseModel`.
- `tienda_online_config.permite_totem` bool default **false** (interruptor maestro; reusa `requiere_lan_mesa`/`rango_lan_mesa` para el control de red local).
- `pedidos_online`: `totem_id` int nullable (FK), `turno` int nullable (número corto diario 1–999), `consumo` varchar(10) nullable (`LOCAL`|`LLEVAR`), `ruc` varchar(20) nullable, `razon_social` varchar(150) nullable.
- Enums: `TipoPedidoOnline.TOTEM`, `CanalPedidoOnline.TOTEM`.
- Permiso nuevo `PEDIDOS_ONLINE_TOTEMS` (administrar tótems), sembrado al rol administrador.

### 3.2 Backend (`electron/handlers`)
- `totem.handler.ts` (admin, con permiso): `get-totems`, `crear-totem`, `actualizar-totem` (nombre, activo, caja, impresora, consumo), `rotar-token-totem` (devuelve URL `<baseUrl>/tienda?totem=<token>`).
- Operación pública `totem.get(token)`: devuelve `{ nombre, consumoLocal, paraLlevar, disponible, motivo }`. `disponible=false` si el tótem está inactivo, `permite_totem` apagado, tienda cerrada, o la caja asignada (o, sin caja, la única caja abierta) no está ABIERTA → el storefront muestra «Tótem fuera de servicio, pedí en caja» antes de que el cliente arme el pedido.
- `pedido.crear` con `tipoPedido: 'TOTEM'`: invitado (sin cuenta), `nombreCliente` obligatorio, `consumo` obligatorio y permitido por el tótem, `ruc`/`razonSocial` opcionales (RUC validado con el mismo formato que la ficha de cliente), control de red local (mismo helper que MESA_QR), anti-abuso: máx. 1 pedido cada 20 s por tótem (`error: 'totem_ocupado'`). Precio recalculado en servidor como hoy. Asigna `turno` = siguiente del día (bajo lock, reinicia a 1 cada día, vuelve a 1 después de 999). `metodoPago = EFECTIVO` (paga en caja).
- Materialización automática siempre (como MESA_QR) con `opts.cajaId = totem.cajaId`. La venta queda sin mesa, igual que PICKUP; la observación de la venta lleva «TÓTEM · Turno N · Nombre · LOCAL/LLEVAR · RUC». Si falla, el pedido queda RECIBIDO y aparece en pendientes del PdV (camino existente) y el cliente igual recibe su número.
- «Retiros en curso» (`pedidos-online-admin.handler.ts`): incluir TOTEM además de PICKUP, mostrando el turno, para que la caja lo encuentre por número, lo cobre (y facture con el RUC) y lo marque LISTO/ENTREGADO.
- Ticket del cliente: tipo nuevo `PEDIDO_TOTEM` en `TIPOS_DOCUMENTO_TICKET` con diseño base (turno grande, nombre, LOCAL/LLEVAR, ítems, total, «Pagá en caja con este número», fecha y hora). Se imprime post-commit en `totem.impresoraId` con `printTicketSpec`; un fallo de impresión se loguea y no rompe el pedido. Editable en el diseñador de tickets (#374).
- Operación pública `totem.llamador(token)`: turnos del día del canal TOTEM en EN_PREPARACION y LISTO (solo `turno` y primer nombre; nada de montos ni RUC), para la pantalla de llamado.

### 3.3 Storefront (`projects/storefront`)
- `TotemService` (análogo a `MesaService`): toma `?totem=` y lo guarda en `localStorage` (sobrevive al recargar el aparato); resuelve `totem.get`.
- Modo tótem (clase `sf-totem` en `body`, siempre tema claro):
  - Pantalla de bienvenida «Tocá para pedir» con logo; luego elegir «Comer acá / Para llevar» (si el tótem permite ambos).
  - Oculta login, «Mi cuenta», «Mis pedidos», delivery, mapa y enlaces externos.
  - Carrito solo en memoria (no escribe `frc_sf_cart`).
  - Checkout: nombre (obligatorio), RUC y razón social (opcional, plegado «¿Necesitás factura con RUC?»), notas; sin dirección ni pago.
  - Pantalla final: «Tu número es **23** · Pagá en caja» durante 20 s y reinicio.
  - Botones ≥ 56 px, texto base mayor, sin hover, sin selección de texto, `user-scalable=no` en modo tótem, layout vertical 1080×1920 y horizontal.
- Reinicio por inactividad (`IdleService`): 90 s sin toques → aviso con cuenta regresiva de 20 s y botón «Sigo acá»; al vencer, borra carrito, nombre, RUC y consumo y vuelve a la bienvenida. No corre en la pantalla de bienvenida.
- Ruta `/llamador?totem=<token>`: dos columnas «En preparación» / «¡Listo! Retirá», polling cada 5 s, letras grandes, para una tele del mostrador.
- `mensajeError` (todos los modos): `producto_no_disponible:X` → «Se terminó X. Sacalo del carrito y elegí otra cosa»; `totem_*` con textos claros; el `default` deja de mostrar el código crudo («No pudimos enviar tu pedido. Pedí ayuda en caja»).

### 3.4 Admin (Angular, Pedidos online)
- Página «Tótems» (junto a «Mesas QR»): alta/edición, caja, impresora, consumo, activar, rotar enlace, copiar URL de la tienda y del llamador, QR para configurar el aparato.
- `tienda-online-config`: casilla «Permitir tótem».

### 3.5 Puesta en el local (no es código; checklist para el propietario)
- Pantalla táctil (ideal 21–27″ vertical) con PC/mini PC o tablet, impresora térmica de red para el ticket, tele para el llamador.
- Navegador en modo kiosco (`chrome --kiosk --noerrdialogs --disable-pinch`) apuntando al **servidor local de Don Franco por la red del local**, no a app.frc-gourmet.com (si se cae internet o el túnel —errores 530 de estos días— el tótem sigue).
- Señalización y alguien del equipo cerca la primera semana.

## 4. Pruebas
- Suite nueva `test:totem` (Postgres, estilo de las suites de pedidos online):
  1. crear pedido TOTEM ok → turno 1, 2…; reinicio diario; materializa en la caja del tótem; venta con observación de turno; ticket enviado a la impresora del tótem (mock de `printSpecs`).
  2. rechazos: token inválido, tótem inactivo, `permite_totem` apagado, fuera de LAN, sin nombre, consumo no permitido, RUC inválido, segundo pedido antes de 20 s, producto pausado.
  3. caja del tótem cerrada → `totem.get` disponible=false y `pedido.crear` no materializa en otra caja equivocada; queda RECIBIDO y visible en pendientes.
  4. `totem.llamador` no devuelve montos, RUC ni apellido; solo turnos del día.
  5. Retiros en curso incluye TOTEM con turno.
  6. Regresión: MESA_QR, PICKUP y DELIVERY sin cambios (suites existentes de pedidos online y zona delivery).
- Storefront: specs de `IdleService` (aviso, «Sigo acá», reinicio borra todo) y de `TotemService`; build de `storefront` y del admin.
- **Cobro y factura real en la vista previa (obligatorio, toca punto de venta):** pedir desde el tótem → ticket → en el PdV buscar el turno en «Retiros en curso» → cobrar en efectivo y con tarjeta → facturar con el RUC cargado en el tótem → marcar LISTO (aparece en el llamador) → ENTREGADO → cierre de caja cuadra.
- Capturas al propietario: bienvenida, carta, checkout con RUC, pantalla del número, aviso de inactividad, llamador y página de administración (tema claro en la tienda).
- `npm run check`, build de producción y `test:all --jobs 3` una vez al final: no puede sumar fallas a las 3 de entorno conocidas (pago-consolidado, permisos, pg-backup).

## 5. Riesgos y mitigación
| Riesgo | Mitigación |
|---|---|
| Pedidos falsos desde internet | Token opaco + control de red local + 1 pedido/20 s por tótem + interruptor `permite_totem` (apagado por defecto) |
| Datos del cliente anterior en pantalla | Carrito en memoria, reinicio por inactividad y tras confirmar; prueba específica |
| Pedido sin caja abierta | `totem.get` lo frena antes; si igual falla queda RECIBIDO en pendientes (camino actual) y el ticket sale igual |
| Impresora sin papel o caída | El número se muestra en pantalla; el fallo no rompe el pedido |
| Cocina saturada | El tótem se apaga con un toque desde admin o con `permite_totem` |
| Cambio en materialización afecta MESA_QR/PICKUP | Solo se agrega una rama TOTEM; suites de regresión |
| Retiros en curso cambia para PICKUP | Solo se amplía el filtro a TOTEM; prueba de regresión |

## 6. Vuelta atrás
- Operativa: apagar `permite_totem` (o el tótem) desde la configuración; nada más cambia.
- Código: revert del PR por squash. La migración es aditiva (tabla y columnas nullable); su `down` las elimina y no toca datos previos.

## 7. Entrega
Rama `feat/totem-autoatencion` desde develop → PR `feat(pedidos-online): tótem de autoatención (fase 1, paga en caja)` → CI verde → auditoría del diff → OK del propietario → squash-merge (genera alpha). Instalar en Don Franco solo con su OK. Las implementaciones están en pausa desde el 18/11: este plan no se implementa hasta que el propietario lo apruebe.

Estimación: 4–5 días de trabajo del bot, en 2 PR: (A) backend + migración + admin + ticket; (B) storefront modo tótem + llamador.

## 8. Ajustes por la auditoría del plan (09/12, aprobada con observaciones)
Estos puntos reemplazan lo dicho arriba donde choquen:
1. **Cocina al cobrar (por defecto).** El pedido TOTEM queda RECIBIDO con su turno y **no** se materializa al crearse. La caja lo busca por turno en «Pedidos del tótem por cobrar», lo cobra y recién ahí se materializa en la caja del tótem y va a cocina (evita comida sin pagar). Opción por tótem `cocina_sin_cobrar` (default false) para el modo «manda a cocina al pedir». Los TOTEM RECIBIDO sin cobrar se cancelan solos a los `minutos_expira` (default 30) y la lista los marca en rojo desde los 10 min.
2. **Caja obligatoria.** `totems.caja_id` es NOT NULL (no hay «única caja abierta» para el tótem). Si esa caja no está ABIERTA, `totem.get` devuelve no disponible y `pedido.crear` rechaza con `totem_sin_caja`.
3. **Red local obligatoria para el tótem**, independiente de `requiere_lan_mesa`: siempre se valida contra `rango_lan_mesa` (o privados por defecto). Se toma solo la IP del socket; detrás del túnel (cloudflared) la IP no es del local, así que los pedidos TOTEM que entran por app.frc-gourmet.com se rechazan (`fuera_de_red_local`): el tótem debe apuntar al servidor local. No se confía en `X-Forwarded-For`. Rate-limit adicional por IP (máx. 6 pedidos/min). Pruebas: pedido por el túnel → rechazado; con `X-Forwarded-For` falsificado → rechazado.
4. **Vuelta atrás.** Los enums se guardan como varchar (verificar en la migración; si fueran enum nativo de Postgres se usa varchar para las columnas nuevas). `down` probado en la suite (up → down → up). Antes de revertir en producción: apagar `permite_totem`, cobrar o cancelar los TOTEM abiertos; el `down` no borra pedidos, solo deja `totem_id`/`turno` si existen datos (se elimina la FK, no las filas). La venta conserva su observación de texto como rastro.
5. **Prueba de cobro y factura** en la vista previa de la estación (base local de prueba, caja de prueba, sin emisión SIFEN: Gourmet hoy imprime factura preimpresa/timbrado local, no envía documentos electrónicos). Antes de instalar en Don Franco: prueba en el hardware real (pantalla táctil, impresora térmica, Chrome kiosco) con el propietario, en horario sin clientes.
6. **Turno:** día de negocio = fecha de apertura de la caja del tótem (no medianoche), zona America/Asuncion; índice único (`totem_id`, `fecha_turno`, `turno`); después de 999 vuelve a 1 saltando los que siguen abiertos.
7. **Envío del pedido:** el reinicio por inactividad se suspende mientras se envía y en la pantalla del número; el botón se bloquea al tocar (sin doble envío) y cada envío lleva una `clave_idempotencia` (uuid) que el servidor deduplica 5 min; si la red falla, reintento con la misma clave y mensaje «Pedí ayuda en caja».
8. **Llamador:** muestra solo el turno (sin nombre). El token del llamador es distinto del del tótem y se rota desde admin.

## 9. Desvíos de la implementación (09/12, aprobados por el propietario)

**OK del propietario (09/12, 05:44, panel):** «Sí, acepto los 5 para la fase 1» (puntos 1 a 5; 6 y 7 son de instalación y pruebas).

Lo implementado sigue §8 (que reemplaza a §3.2 donde chocan: cocina al cobrar, expiración a los 30 min, caja obligatoria, red local, idempotencia, llamador solo con turnos). Además se aparta del plan en esto:
1. **Puesto de caja en vez de `caja_id`.** `cajas` es una sesión que se abre y cierra cada día: atar el tótem a una sesión lo deja fuera de servicio al día siguiente. El tótem se ata al dispositivo (puesto) y usa la caja ABIERTA de ese puesto. Sin caja abierta → fuera de servicio y `totem_sin_caja` (igual que §8.2).
2. **Permiso:** se reutiliza `PEDIDOS_ONLINE_CONFIGURAR` en vez de crear `PEDIDOS_ONLINE_TOTEMS` (quien configura la tienda online administra sus tótems).
3. **Ticket fijo** en código (turno, nombre, consumo, ítems, total, RUC, «pagá en caja», validez en minutos, fecha). No entra todavía al diseñador de tickets (#374).
4. **Sin lista aparte «Pedidos del tótem por cobrar».** El pedido entra a la bandeja de Pedidos Online como RECIBIDO con «T<turno> · Nombre»; la cajera lo acepta cuando el cliente se acerca a pagar: ahí se materializa en la caja del tótem como Delivery RETIRO, va a cocina y aparece en «Retiros en curso» con el turno, donde se cobra y factura. No hizo falta ampliar ningún filtro. Si nadie lo acepta, a los N minutos se cancela solo (no se cocinó nada).
5. **Aviso de la expiración:** el ticket dice «VALIDO POR N MINUTOS» y la pantalla del número dice «pagá en caja … en los próximos N minutos».
6. **Instalación:** como loopback no cuenta como red local, el tótem tiene que abrir la tienda por la IP de LAN del servidor (no `localhost` ni el túnel). Va en el checklist de instalación.
7. **Suite en SQLite**, como el resto de `test:all` (no en Postgres). La prueba de punta a punta (vista previa) también corre en SQLite.
