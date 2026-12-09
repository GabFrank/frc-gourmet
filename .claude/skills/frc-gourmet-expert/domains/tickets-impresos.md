# Tickets impresos — qué imprime el sistema y para qué

> Quince documentos distintos salen por impresora térmica. Todos comparten el
> mismo motor (`electron/utils/ticket.utils.ts` → ESC/POS), pero **no comparten
> propósito**: cada uno se escribió para que alguien concreto haga algo
> concreto con el papel en la mano. Antes de tocar cualquiera, preguntarse
> quién lo recibe y qué decide con él.

Casi todo vive en `electron/handlers/documentos-tickets.handler.ts`.

---

## El catálogo

| # | Ticket | Handler IPC | Quién lo recibe | Para qué |
|---|---|---|---|---|
| 1 | **Comanda de cocina** | `print-comanda` | El cocinero del sector | Qué preparar. **Sin precios**: al cocinero no le sirven y ocupan lugar |
| 2 | **Ticket de venta** | `print-venta-ticket` | El cliente | Comprobante de lo que pagó |
| 3 | **Pre-cuenta** | `print-precuenta` | El cliente, en la mesa | Qué va a pagar, **antes** de pagar. Mismo builder que el #2 con `isPrecuenta: true` |
| 4 | **Ticket de delivery** | `delivery-imprimir-ticket` | El repartidor | Adónde va, y **cuánto cobrar** |
| 5 | **Recibo de cobro CPC** | `print-recibo-cobro-cuota-ticket` | El cliente que paga una cuota | Constancia de que pagó |
| 6 | **Recibo de pago CPP** | `print-recibo-pago-cuota-ticket` | El proveedor que cobra | Constancia de que se le pagó |
| 7 | **Retiro de caja** | `print-retiro-caja-ticket` | Quien retira la plata | Constancia con firma |
| 8 | **Vale / adelanto** | `print-vale-ticket` | El funcionario | Constancia del adelanto, con firma |
| 9 | **Pagaré CPC** | `print-pagare-cpc-ticket` | El cliente a crédito | Documento de la deuda |
| 10 | **Acreditación POS** | `print-acreditacion-pos-ticket` | Quien concilia | Constancia de la acreditación bancaria |
| 11 | **Conteo de caja** | `print-conteo-caja-ticket` | El cajero | Arqueo: qué había en el cajón |
| 12 | **Cierre de caja** | `print-cierre-caja` | El cajero y el gerente | Resumen del turno |
| 13 | **Página de prueba** | `print-test-page` | El técnico | Verificar que la impresora responde |
| 14 | **Ficha de cantina** | hook post-cobro / `print-fichas-venta` (reimpresión) | El cliente, que la canjea en la barra | Vale UN producto (o N, si es POR_ITEM). Sólo venta directa. Ver abajo |
| 15 | **Ticket del tótem** | `imprimirTicketTotem` al crear el pedido / `reimprimir-ticket-totem` | El cliente del tótem | Su **turno** grande, lo pedido y «pagá en caja». Documento `PEDIDO_TOTEM` del diseñador. Ver [pedidos-online.md](pedidos-online.md#canal-totem-tótem-de-autoatención-en-el-local) |

---

## Cómo se agrupan

**Los tres que listan productos** (#1 comanda, #2/#3 venta y pre-cuenta, #4
delivery) son los únicos que muestran ítems, y por eso los únicos donde importa
el **detalle de variación** — tamaño, sabores, ingredientes sacados,
adicionales y observaciones. Los tres lo arman con la misma función,
`cargarDetalleDeItems`, y esa unicidad es deliberada: cuando cada uno lo
componía por su cuenta, el ticket del cliente imprimía «1 PIZZA» mientras la
comanda decía «PIZZA GRANDE CALABRESA SIN CEBOLLA». El panel del PdV consume
la misma fuente vía `get-detalle-variacion-items`.

**Los cinco recibos con firma** (#5 a #9) salen casi todos de
`printReciboGenericoInternal`, parametrizado por título y etiquetas. Si hace
falta uno nuevo del mismo tipo, se agrega ahí y no se copia el bloque.

**Los dos de caja** (#11, #12) son resúmenes: no tienen destinatario externo,
se archivan.

---

## Convenciones que valen para todos

- **La cantidad va con `ticketCantidad(qty, ancho)`**, que produce `1  x  ` —
  la `x` **separada** del número, no pegada. `1x` se lee como un código; `1  x`
  se lee como «uno por». El bloque es de ancho fijo para que la `x` caiga en la
  misma posición en todas las líneas aunque una diga 1 y la siguiente 12; con
  tres dígitos empuja la `x` un lugar en vez de desbordar la columna. La
  columna CANT es **6 fija** por eso: con 5 no entra la separación.
- **Totales en todas las monedas activas.** Los tickets con un total a pagar
  (#2, #3, #4) lo muestran también en las demás monedas configuradas, según la
  cotización vigente (`buscarCotizacion`). En el ticket de delivery se repite
  bajo el «A COBRAR»: el repartidor cobra en la puerta, sin sistema y sin nadie
  a quien preguntarle. Si falta la cotización, **la moneda se omite** — nunca
  se imprime un número convertido con rate 1.
- **Los anchos son 32, 42 o 48 columnas** según la impresora. `ticketColumns`
  **trunca** lo que no entra; para texto largo (direcciones, nombres de
  variación) usar líneas a ancho completo o envolver con `envolverDetalle`.

- ⚠️ **El papel es CP437, no Unicode.** Ver la sección siguiente: es el gotcha
  que más silenciosamente rompe tickets.
- **Strings en UPPERCASE**, como todo lo que va a BD y a papel.
- **Ningún handler de impresión es libre**: todos llevan `ensurePermission`,
  casi siempre con `DOCUMENTOS_IMPRIMIR_TICKET` más el permiso del dominio
  (`VENTAS_PDV`, `CAJA_MAYOR_OPERAR`, `CPC_COBRAR`…). La reimpresión del
  ticket de venta pide uno aparte, `DOCUMENTOS_REIMPRIMIR_TICKET_VENTA`.

---

## El charset: por qué en el papel aparecen signos de pregunta

Las térmicas imprimen con **CP437** (`characterSet` de la impresora, default
`PC437_USA`). La librería manda `?` por **todo** lo que no entra en ese
charset, y no avisa: el ticket sale, no hay error en ningún log, y en el papel
hay un signo de pregunta donde iba un carácter.

Verificado carácter por carácter el 2026-08-25:

| Se pierden | Sobreviven |
|---|---|
| `×` `—` `–` `→` `€` `₲` `✓` **`Á`** | `á é í ó ú ñ Ñ ü É ¿ ¡ · º °` |

**Lo de `Á` es lo que más muerde**, y era un bug previo a todo esto: como
**todos los strings van en UPPERCASE**, un cliente llamado «Ángel» se imprimía
**«?NGEL»** en todos los tickets. No es un caso de borde — es cualquier nombre
con tilde en la primera letra.

`sanitizarParaTicket` (en `ticket.utils.ts`) lo resuelve, y corre **al
construir cada línea, no al mandarla**. El orden importa: `→` pasa a `->`, o
sea un carácter que se vuelve dos, y sanear después de calcular el padding
correría las columnas. Como efecto colateral bueno, los tests ven exactamente
lo que sale impreso.

Qué hace:

- **Espacios duros a espacio** (`U+00A0`, `U+202F`, `U+2009`, `U+2007`). Desde
  2026-10 — hasta entonces **la hora de todos los tickets salía `06:50 p.?m.`**:
  `toLocaleString('es-PY')` separa «p.» de «m.» con un U+00A0 (y según la
  versión de ICU, U+202F). Lo destapó el test de fichas; nadie lo había notado
  en el papel.
- Tipográficos con equivalente ASCII: `×`→`x`, `—`→`-`, `→`→`->`, `…`→`...`,
  comillas curvas a rectas, `₲`→`Gs.`.
- Acentuadas que el charset no tiene: se les saca el acento. **«ANGEL» se lee;
  «?NGEL» no.**
- El `·` se degrada a `-` **aunque CP437 lo tenga**: en 203dpi queda casi
  invisible, y el separador de variación («GRANDE · BACON») es justo donde
  tiene que leerse.

**Si agregás texto a un ticket, no hace falta que llames al saneador**: los
constructores (`ticketText`, `ticketKv`, `ticketColumns`) ya lo aplican. Lo que
sí hace falta es no asumir que un símbolo lindo va a salir. Tests en
`scripts/test-ticket-venta-e2e.ts`, bloque «charset».

---

## Ruteo: qué impresora recibe cada cosa

Dos roles en `sector_impresoras` (`SectorImpresoraRol`):

- **`COMANDA`** — la impresora de un sector de cocina. La comanda se rutea por
  la M2M `producto_sectores`: un pedido con productos de tres sectores imprime
  **tres** comandas distintas, cada una con sus ítems.
- **`TICKET_VENTA`** — la impresora del mostrador. Recibe todo lo demás.

El ticket de delivery usa `TICKET_VENTA`, no `COMANDA`: es el papel que se va
con el repartidor, no el que se queda en la cocina. Un delivery imprime **las
dos cosas** — su comanda por sector y su ticket de reparto.

> ⚠️ **Quién va a cocina lo deciden TRES gates que hay que mover juntos.**
> Detalle y tabla en [cocina-impresion.md](cocina-impresion.md) — es el bug que
> hizo que ningún delivery imprimiera su comanda durante días, en silencio.

---

## Fichas de cantina (#14)

En la cantina de eventos el cliente paga en caja y retira en la barra con
fichas. Es el único ticket que **es plata**: cada papel vale un producto, así
que casi todo su diseño es antifraude.

- **Sólo venta directa** (`esVentaDirecta`: sin mesa, comanda ni delivery, canal
  `LOCAL`) y **sólo al concluir**: nunca se entrega una ficha sin cobrar.
- **Todas las fichas en UN trabajo** (`printTicketSpecs`), cada una con su
  avance arriba, avance abajo y corte. Es todo o nada.
  - No un trabajo por ficha: mandados uno detrás de otro, la térmica perdía el
    principio del trabajo que llegaba mientras cortaba el anterior; las fichas
    2..N salían sin el encabezado del evento y con la línea `=` mocha
    (verificado con papel, térmica USB de 58 mm, 2026-10-30).
  - No un único spec con `{type:'cut'}` intermedios: el `cut` intermedio no
    avanza el papel hasta la cuchilla y rebanaba el final de cada ficha. El
    fallback CUPS ignora `cut`, así que ahí sale una tira.
- **Correlativo por venta** (`FICHA 3/7`) y código `venta-numero`.
- **Ticket de pago antes que fichas**, en la misma cadena (`imprimirPostConclusion`).
- **Claim antes de imprimir** (`ventas.fichas_emitidas_at`): si la impresora
  falla quedan emitidas sin papel y se reimprimen; nunca se imprimen dos veces.
- **Sólo con `Pago`**: concluir sin cobrar no entrega fichas.
- **Reimpresión** marcada `** REIMPRESION **` y con código `-R<n>`, permiso propio
  y contador (sólo suma si salió alguna ficha). No acepta `printerId`.

Va a la impresora de tickets de la caja (`TICKET_VENTA` / `Dispositivo.printerTicket`),
no hay rol `FICHA`. Detalle completo → [ventas-pdv.md](ventas-pdv.md) §Fichas de cantina.

## Modo del pedido en el ticket de delivery

El mismo ticket sirve para reparto y para retiro; lo que cambia es el
encabezado —`DELIVERY` o **`RETIRO EN LOCAL`**— y que en un retiro se omiten
dirección, zona y repartidor, que no existen. Ver
[pedidos-online.md](pedidos-online.md) y el modo `RETIRO` de `Delivery`.

---

## Diseñador de tickets (#374, nov 2026)

Plan: `docs/planes/PLAN-disenador-tickets.md`. Menú **Configuración → «Diseño de tickets»** (`ListTicketDisenosComponent`, permiso `TICKETS_DISENAR`, módulo SISTEMA). Cubre los **13 tickets térmicos**: `COMANDA`, `VENTA`, `PRECUENTA`, `DELIVERY`, `FICHA`, `CIERRE_CAJA`, `CONTEO_CAJA`, `RETIRO_CAJA`, `VALE`, `PAGARE_CPC`, `RECIBO_COBRO_CUOTA`, `RECIBO_PAGO_CUOTA`, `ACREDITACION_POS`. La factura (diseñador PDF propio) y los PDF A4 quedan fuera.

**Principio rector — fábrica intacta:** sin diseño activo, cada builder de `documentos-tickets.handler.ts` imprime **byte a byte** lo de siempre (gate: `test:ticket-disenos-dorado`, snapshot de líneas y bytes ESC/POS de los 13). Los builders sólo exponen un **contexto** (variables y listas) y marcan **secciones** (`encabezado`, `items`, `totales`, `pagos`, `pie`…) sobre el mismo `lines`. «Restaurar fábrica» = desactivar el diseño.

**Datos:** `TicketDiseno` (`sistema/ticket-diseno.entity.ts`, tabla `ticket_disenos`): `tipo_documento`, `nombre`, `impresora_id` (null = todas; FK `printers` ON DELETE SET NULL), `activo`, `modo` `ESCPOS|IMAGEN`, `layout` `FLUJO|LIBRE` (LIBRE sólo con IMAGEN), `definicion` (JSON de bloques), `version`. `TicketDisenoHistorial` (`ticket_disenos_historial`): acción CREAR/EDITAR/ACTIVAR/DESACTIVAR/BORRAR, usuario y definición anterior. Migración `1795200000000-TicketDisenos` (aditiva, con `down`). Modelo/tipos en `ticket-diseno.model.ts`.

**Resolución al imprimir** (`electron/utils/ticket-disenos/aplicar.ts`, `aplicarDiseno`): activo de (tipo, impresora real de destino según `getPrinterByRol`) → activo de (tipo, null) → fábrica. A lo sumo uno activo por (tipo, impresora): al activar, el handler desactiva los demás en la misma transacción. Caché de activos con TTL 30 s (y se invalida al guardar/activar). **Cualquier error del diseño → log + imprime fábrica**; en IMAGEN el render tiene timeout de 8 s (`TIMEOUT_IMAGEN_MS`) y, si falla, sale fábrica. IMAGEN con impresora en fallback texto plano (LPR/CUPS) → imprime ESC/POS por flujo. Un diseño `FICHA` se aplica a cada ficha; la comanda, por impresora de sector.

**Bloques** (`definicion`): `texto` (con `{{variables}}`, alineación, negrita, tamaño, invertido, subrayado), `variable`, `lista` (items/pagos/adicionales con columnas en %), `totales`, `seccion` (inserta una sección de fábrica tal cual), `separador`, `espacio`, `qr`, `imagen` (logo o base64 ≤ 300 KB), `corte`, `beep`; todos con `condicion?`. En modo imagen, texto/variable admiten `fuente` (lista cerrada `FUENTES_IMAGEN`), `tamanoPx` 10–72 y `cursiva`; en ESC/POS se ignoran. El **diseño base** de cada tipo = sus secciones de fábrica en orden (renderiza los mismos bytes). Variables por tipo en `catalogo.ts`; variable inexistente → vacío. Todo texto pasa por `sanitizarParaTicket` (CP437). Los documentos legales/de control (pagaré, vale, retiro, conteo, cierre, acreditación POS, recibos) tienen secciones **requeridas**: el handler rechaza guardar/activar sin ellas.

**Motor:** `render-escpos.ts` (puro → `TicketLine[]`), `render-html.ts` + `render-imagen.ts` (HTML 576 px/80 mm o 384 px/58 mm → `BrowserWindow` offscreen sandbox, sin JS, CSP estricta → PNG → `printImageBuffer`), `contexto.ts`, `secciones.ts`, `muestras.ts` + `muestras-ejemplo.ts` (vista previa: último documento real → ticket de ejemplo con datos ficticios → rótulos).

**Canales** (`electron/handlers/ticket-disenos.handler.ts`, permiso `TICKETS_DISENAR`): `ticket-disenos-catalogo`, `-list`, `-get`, `-save`, `-activar`, `-desactivar` (restaurar fábrica), `-delete`, `-historial`, `-preview` (HTML para `<iframe sandbox srcdoc>`), `-imprimir-prueba`.

**Tests:** `test:ticket-disenos-dorado` (fixture `scripts/fixtures/ticket-disenos-dorado.json`; si cambiás a propósito un ticket de fábrica, hay que regenerar el snapshot), `test:ticket-disenos-motor`, `test:ticket-disenos-migracion`.

**Vuelta atrás operativa:** «Restaurar fábrica» en el tipo (o `UPDATE ticket_disenos SET activo=false`), sin reinstalar.

## Dónde tocar cada cosa

| Querés cambiar… | Andá a |
|---|---|
| El contenido de un ticket | El `print*Internal` correspondiente |
| El detalle de variación de un ítem | `cargarDetalleDeItems` — cambia los tres a la vez |
| Cómo se dibuja una línea | `electron/utils/ticket.utils.ts` (`ticketText`, `ticketKv`, `ticketColumns`) |
| El encabezado de empresa | `ticketHeaderEmpresa` |
| A qué impresora va | `sector_impresoras` + el rol que pide el handler |

Tests: `scripts/test-ticket-venta-e2e.ts` cubre contenido del ticket de venta y
pre-cuenta, el detalle de variación y el gate de cocina.
