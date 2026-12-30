# PLAN — Diseñador de tickets imprimibles (térmicos)

Rama: `bot/ceo-frc-gourmet/feat-disenador-tickets` (desde develop `a1b9bae5`).
Pedido del propietario (29/11/2026): «todo lo que el sistema puede imprimir tenemos que poder modificarlo en el propio sistema».

## 1. Decisiones del propietario (29/11, 22:08)

| Tema | Decisión |
|---|---|
| Motor | **El usuario elige por diseño**: ESC/POS por bloques (texto nítido, rápido) o **imagen** (render completo → raster). |
| Alcance | **Los 13 tickets térmicos**: comanda, ticket de venta, precuenta, delivery, fichas, cierre de caja, conteo de caja, retiro, vale, pagaré CPC, recibo cobro cuota, recibo pago cuota, acreditación POS. Factura (diseñador PDF propio) y PDFs A4 quedan fuera. |
| Armado | **Ambos, el usuario escoge**: lista de bloques ordenables (flujo) o lienzo libre X/Y. El lienzo libre solo existe en modo imagen (ESC/POS no posiciona en X/Y). |
| Alcance del diseño | **Uno activo por tipo + excepción opcional por impresora**. |
| Merge | PR listo con CI verde y capturas; **merge con OK del propietario después de imprimir una prueba en el local**. |

## 2. Cómo imprime hoy (investigado en el código)

- Todos los builders de `electron/handlers/documentos-tickets.handler.ts` arman un `TicketSpec { printerWidth, lines: TicketLine[] }` (`electron/utils/ticket.utils.ts`: text/separator/blank/kv/columns/cut/qr/image/beep) y lo mandan con `printTicketSpec(s)` → `node-thermal-printer` (ESC/POS) o fallback texto plano (CUPS/LPR).
- Ancho: `printerWidthToChars(printer.width)` → 32 (58 mm) o 48 (80 mm). Producción: cocina 80 mm red, caja epson LPR 32 col, caja system 32 col (default), delivery LPR 48 col.
- Ya existe un render HTML → imagen con `BrowserWindow` offscreen + `capturePage` (`electron/utils/resumen-caja-imagen.util.ts`) y `node-thermal-printer` tiene `printImageBuffer`.

## 3. Principio rector: el diseño de fábrica no cambia

- **Sin diseño activo, el camino es el de hoy, byte a byte.** El diseño de fábrica es el código actual; «Restaurar fábrica» = desactivar el diseño personalizado.
- Cada builder se toca solo para (a) exponer sus datos en un **contexto** (variables y listas) y (b) **marcar secciones** sobre el mismo array `lines` (índices de inicio/fin: `encabezado`, `items`, `totales`, `pagos`, `pie`…). No se reescribe ninguna línea de fábrica.
- Gate: prueba dorada que genera las líneas y los bytes ESC/POS de los 13 builders con datos fijos **antes y después** del cambio y exige igualdad exacta (snapshot capturado en develop y versionado en el test).

## 4. Modelo de datos

Entidad nueva `TicketDiseno` (`src/app/database/entities/sistema/ticket-diseno.entity.ts`, tabla `ticket_disenos`, `BaseEntity`):

| Columna | Tipo | Notas |
|---|---|---|
| `tipo_documento` | varchar(40) | `COMANDA`, `VENTA`, `PRECUENTA`, `DELIVERY`, `FICHA`, `CIERRE_CAJA`, `CONTEO_CAJA`, `RETIRO_CAJA`, `VALE`, `PAGARE_CPC`, `RECIBO_COBRO_CUOTA`, `RECIBO_PAGO_CUOTA`, `ACREDITACION_POS` |
| `nombre` | varchar(80) | |
| `impresora_id` | int null, FK `printers` ON DELETE SET NULL | null = vale para todas |
| `activo` | boolean default false | |
| `modo` | varchar(10) | `ESCPOS` \| `IMAGEN` |
| `layout` | varchar(10) | `FLUJO` \| `LIBRE` (LIBRE solo con IMAGEN; validado en handler) |
| `definicion` | text (JSON) | bloques (§5) |
| `version` | int default 1 | versión del esquema de bloques |

- Regla: **a lo sumo uno activo por (tipo, impresora)**; al activar uno, el handler desactiva los otros del mismo par en la misma transacción (no índice parcial, para que SQLite y Postgres se comporten igual).
- Resolución al imprimir: activo con `(tipo, impresora_id = impresora destino)` → activo con `(tipo, null)` → fábrica.
- Migración `1795200000000-TicketDisenos.ts` (Postgres + SQLite, con `down` que hace DROP). Registrar en `entities/index.ts` y en la lista de migraciones.
- Permiso nuevo `TICKETS_DISENAR` (ver/crear/editar/activar). **Implementado:** va en `SEED_PERMISOS` (como los demás permisos del sistema; el admin lo recibe con el sembrado), no en la migración.
- **Agregado al implementar:** tabla `ticket_disenos_historial` (entidad `TicketDisenoHistorial`: diseño, tipo, acción CREAR/EDITAR/ACTIVAR/DESACTIVAR/BORRAR, usuario, definición anterior) y canal `ticket-disenos-historial`, para saber quién cambió cada ticket y poder recuperar una versión anterior. Misma migración, también aditiva.

## 5. Bloques (definición JSON)

Comunes: `id`, `tipo`, `condicion?` (`{ variable, op: '='|'!='|'vacio'|'novacio', valor? }` → «solo si es delivery», «solo si hay observación»), y en LIBRE `x,y,w,h` en px de papel.

| Bloque | Opciones |
|---|---|
| `texto` | texto con `{{variables}}`, alineación, negrita, tamaño (normal/alto/ancho/grande), invertido, subrayado |
| `variable` | etiqueta + variable, formato (texto, monto, fecha, fecha-hora, cantidad), como `kv` o línea |
| `lista` | lista del contexto (`items`, `pagos`, `adicionales`…), columnas `{campo, ancho %, alineación, formato}`, encabezado sí/no, sub-líneas (observación/adicionales) |
| `totales` | filas `{etiqueta, variable, negrita}` |
| `seccion` | inserta una **sección de fábrica** tal cual (`encabezado`, `items`, `totales`…) |
| `separador` | carácter |
| `espacio` | cantidad de líneas |
| `qr` | dato con `{{variables}}`, tamaño |
| `imagen` | logo de la empresa o imagen subida (base64, ≤ 300 KB) |
| `corte`, `beep` | |

- **Diseño base** de cada tipo = la lista de sus secciones de fábrica en orden. Gate: renderizar el diseño base da **los mismos bytes** que fábrica. Así el usuario arranca desde lo que imprime hoy y le agrega, quita o reordena bloques.
- Ancho: los anchos de columna van en % y se reparten sobre 32 o 48 columnas; el mismo diseño sirve en 58 y 80 mm. El texto pasa siempre por `sanitizarParaTicket` (CP437).
- Variables: catálogo por tipo (`electron/utils/ticket-disenos/catalogo.ts`), compartido con la UI vía IPC para el selector. Variable inexistente → cadena vacía (nunca rompe la impresión).

## 6. Motor (`electron/utils/ticket-disenos/`)

- `render-escpos.ts`: `renderDiseno(def, ctx, secciones, width) → TicketLine[]`. Puro, sin IO → testeable.
- `render-imagen.ts`: `TicketLine[]` (FLUJO) o bloques posicionados (LIBRE) → HTML autocontenido (576 px para 80 mm, 384 px para 58 mm) → `BrowserWindow` offscreen → PNG → `printImageBuffer` + corte. El mismo HTML sirve de **vista previa** en el diseñador.
- `aplicar.ts`: `aplicarDiseno(dataSource, tipo, printer, ctx, lineasFabrica, secciones)` → resuelve el diseño (§4); sin diseño devuelve `lineasFabrica` sin tocar. **Cualquier error del diseño (JSON roto, render que falla) → log + imprime fábrica**: un diseño mal hecho nunca deja a la cocina sin comanda. Caché en memoria de los diseños activos, invalidada al guardar/activar.
- En modo IMAGEN con impresora en fallback texto plano (LPR/CUPS sin ESC/POS) → se imprime en ESC/POS por flujo y se avisa en el log (la imagen no sale por texto plano). El diseñador muestra esa advertencia al elegir IMAGEN.
- Fichas: el diseño aplica a cada ficha. Comanda: aplica por trabajo de impresora (cada sector tiene la suya → la excepción por impresora resuelve «cocina distinta de barra»).

## 7. IPC y UI

- Handler nuevo `electron/handlers/ticket-disenos.handler.ts`: `ticket-disenos-list`, `-get`, `-save`, `-delete`, `-activar`, `-desactivar` (= restaurar fábrica), `-catalogo(tipo)`, `-diseno-base(tipo)`, `-preview({tipo, definicion, modo, layout, width, documentoId?})` → HTML (con datos reales del último documento de ese tipo o de ejemplo), `-imprimir-prueba({…, printerId})`. Todos chequean `TICKETS_DISENAR`. Expuestos en `preload` y `repository.service.ts`.
- Página Angular `src/app/pages/configuracion/disenador-tickets/` (menú Configuración → «Diseño de tickets»):
  - Lista: por tipo, diseños con impresora, estado activo, botones Nuevo (desde diseño base), Duplicar, Activar, Restaurar fábrica.
  - Editor: arriba modo (ESC/POS / Imagen) y armado (Lista / Lienzo libre, este último solo con Imagen); izquierda paleta de bloques; centro lista con drag & drop (CDK) o lienzo con arrastre de cajas; derecha propiedades del bloque seleccionado (variables desde el catálogo, condición); vista previa del papel en vivo a 58 y 80 mm; «Imprimir prueba» a la impresora elegida.
- Estilo como el diseñador de facturas (Material), en tema claro y oscuro.

## 8. Pruebas

1. `test:ticket-disenos-dorado`: los 13 builders con datos fijos → líneas + bytes ESC/POS (buffer de `armarBufferEscPos`) iguales al snapshot de develop. Y diseño base renderizado == fábrica.
2. `test:ticket-disenos-motor`: cada bloque, condiciones, anchos 32/48, variables faltantes, sanitizado CP437, LIBRE rechazado en ESC/POS, error de diseño → fábrica.
3. `test:ticket-disenos-migracion`: up/down en SQLite y Postgres; unicidad de activo por (tipo, impresora); resolución impresora → tipo → fábrica.
4. Suites existentes que tocan impresión: `test:fichas`, `test:delivery`, `test:delivery-impresora`, `test:cobro-parcial`, `test:permisos`.
5. `npm run build`, `check`, `test:all` una vez al final (no sumar fallas a las conocidas).
6. Interfaz en la vista previa/Electron de la estación: crear un diseño de comanda y de ticket de venta, activarlo, **cobrar y facturar una venta en la copia** y ver que el ticket sale con el diseño (capturas de la vista previa y del PNG en modo imagen al propietario). Restaurar fábrica y verificar que vuelve igual.
7. **No puedo imprimir en papel**: lo dice el PR. El merge espera la prueba impresa del propietario en el local.

## 9. Riesgos y mitigación

| Riesgo | Mitigación |
|---|---|
| Romper comanda/ticket de venta en producción | Sin diseño activo el camino es idéntico (prueba dorada de bytes); error de diseño → fábrica; nada viene activo tras la migración. |
| Imagen lenta o borrosa en 58 mm | Elegible por diseño; el diseñador lo advierte; ESC/POS sigue por defecto. |
| Impresora sin ESC/POS (LPR texto) con diseño IMAGEN | Cae a ESC/POS flujo + log. |
| Caracteres que la térmica no imprime | Todo texto por `sanitizarParaTicket`. |
| Migración en Postgres de Don Franco | Tabla nueva sin tocar las existentes; `down` probado. |

## 10. Vuelta atrás

- Operativa inmediata: «Restaurar fábrica» en el tipo afectado (o `UPDATE ticket_disenos SET activo=false`) → vuelve al código de fábrica sin reinstalar.
- Código: revert del squash-merge por PR (con OK del propietario); la migración `down` elimina las dos tablas (`ticket_disenos` y `ticket_disenos_historial`). La fila del permiso `TICKETS_DISENAR` queda en `permissions` (la siembra `SEED_PERMISOS`; sin la pantalla no habilita nada).

## 11. Fases

1. Contexto + secciones en los 13 builders + prueba dorada (snapshot de develop primero).
2. Entidad, migración, permiso, handler IPC, `aplicarDiseno` en los 13 puntos de impresión.
3. Motor ESC/POS + diseño base + pruebas de motor.
4. Motor imagen (FLUJO y LIBRE) + vista previa.
5. UI del diseñador (lista + editor + lienzo + vista previa + imprimir prueba).
6. Pruebas de interfaz con cobro y factura, test:all, auditoría del diff, PR en borrador con capturas. Merge solo con OK del propietario tras imprimir en el local.

## 12. Observaciones de la auditoría del plan (29/11, aprobada) — se aplican al implementar

1. **Fallback también en IMAGEN:** el render (BrowserWindow + capturePage) corre con timeout de 8 s; si falla, vence o `printImageBuffer` tira error, se imprime la versión de fábrica (ESC/POS) en la misma llamada. Prueba en `test:ticket-disenos-motor` con un render que lanza y otro que no responde.
2. **HTML seguro:** todo texto (variables y texto libre) se escapa; la ventana offscreen usa `sandbox`, `javascript: false`, sin `nodeIntegration`, CSP `default-src 'none'; img-src data:; style-src 'unsafe-inline'`; imágenes solo inline base64 (el logo se lee de disco y se convierte). La vista previa del diseñador se muestra en `<iframe sandbox srcdoc>`.
3. **Documentos con contenido legal o de control** (pagaré CPC, vale, retiro, conteo y cierre de caja, acreditación POS, recibos de cuotas): las secciones obligatorias (leyenda del pagaré, montos, firmas, totales) quedan marcadas como requeridas en el catálogo; el handler rechaza guardar o activar un diseño de esos tipos sin ellas. Auditoría: `created_by`/`updated_by` del `BaseEntity` más un registro en `ticket_disenos_historial` (diseño, usuario, acción, definición anterior, fecha) en cada guardar/activar/desactivar/borrar.
4. **Caché con TTL:** los diseños activos se cachean 30 s (además de invalidarse al guardar o activar). Un `UPDATE` directo o un cambio desde otra PC vale a los 30 s sin reiniciar.
5. **Dorado de punta a punta:** además del builder, la prueba dorada pasa por la función de impresión completa con `aplicarDiseno` conectado y sin diseño activo (impresora simulada que captura los bytes ESC/POS y el texto plano del fallback), incluidos los extras del ticket de venta (cajón, beep, corte).
6. **Precisiones:** un diseño de tipo `FICHA` se aplica a cada ficha impresa; la excepción por impresora usa la impresora real de destino que resuelve `getPrinterByRol` en todos los tipos (no solo comanda). En la prueba de interfaz la copia usa solo impresoras simuladas (tipo archivo/consola en la base local); no hay ninguna impresora de producción configurada en la estación.

## 13. Ampliación 30/11: ticket de ejemplo y letra en modo imagen (pedido del propietario, plan auditado y aprobado)

- **Ticket de ejemplo:** sin documentos reales de un tipo, la vista previa muestra un ticket completo armado con los datos semilla (ficticios) de la prueba dorada: `electron/utils/ticket-disenos/muestras-ejemplo.ts` (generado; módulo TS para que entre al instalador) y `muestras.ts` (carga, fechas ISO → `Date`, copia por pedido). Orden: último documento real → ticket de ejemplo → rótulos. Regenerar con `npm run test:ticket-disenos-dorado -- --grabar-muestras`; la prueba dorada falla si quedaron desactualizadas.
- De paso: la muestra real de la COMANDA toma la última venta con mesa o comanda (antes, la última venta, que podía ser de mostrador), y el acta de conteo tiene ejemplo (no sale de la base).
- **Letra propia (solo modo imagen)** en bloques texto y variable: `fuente` (lista cerrada `FUENTES_IMAGEN`, 8 fuentes con su pila CSS), `tamanoPx` (entero 10–72) y `cursiva`. Se dibuja como un párrafo con ajuste de línea real. En ESC/POS se ignoran: la impresora usa su letra interna (4 tamaños + negrita/subrayado/invertido); Font B queda fuera porque cambia las columnas.
- **Vuelta atrás con diseños ya guardados:** el código anterior ignora los campos desconocidos (no valida campos extra): el diseño sigue imprimiendo, con la letra monoespaciada de siempre. Si la fuente no está instalada en la PC, el CSS cae a la siguiente de la pila (sans-serif/serif/monospace).
