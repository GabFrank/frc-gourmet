# PLAN — Tótem de autoatención, fase 2 (mismo PR #382, sin pago en el tótem)

Fecha: 09/12/2026 · Autor: CEO FRC Gourmet · Pedido del propietario (09/12 09:35): «quiero la fase 2 en el mismo PR, lo único que dejamos afuera es pagar en el tótem».
Base: rama `bot/ceo-frc-gourmet/feat-totem-autoatencion` (PR #382, fase 1 según `PLAN-totem-autoatencion.md` §8 y §9). Fuera de alcance: pago con POS/QR en el tótem (depende de #376/#370), próxima entrega.

## 1. Problema
La fase 1 dejó afuera, a propósito, siete piezas. El propietario quiere todas en el mismo merge:
1. Sugerencias de venta («¿le sumás una bebida?»).
2. Ocultar lo agotado mirando el stock real (hoy solo se ocultan los pausados a mano).
3. Otros idiomas en el tótem.
4. Pasar el pedido a LISTO solo cuando cocina termina en el KDS (hoy lo marca la caja a mano).
5. Ticket del tótem editable en el diseñador de tickets (#374) (hoy es fijo, desvío §9.3).
6. Lista propia «Tótem por cobrar» en caja (hoy los pedidos se mezclan en la bandeja, desvío §9.4).
7. Opción por tótem «mandar a cocina sin cobrar» (`totems.cocina_sin_cobrar`, la columna ya existe y está en false; plan §8.1).

## 2. Cambios

### 2.1 Base de datos (migración aditiva nueva, `1795500000000-TotemFase2`)
- `tienda_online_config.totem_sugeridos` text NULL: JSON con hasta 6 ids de producto para sugerir.
- `tienda_online_config.ocultar_sin_stock` boolean default **false** (interruptor; vale para tienda, mesa y tótem).
- `tienda_online_config.listo_desde_kds` boolean default **false**.
- `totems.idiomas` varchar(20) default `'es'` (lista separada por coma de `es`, `pt`, `en`).
- Sin cambios en datos existentes. `down` elimina las columnas (Postgres) y es no-op en SQLite viejo, como la migración de la fase 1.

### 2.2 Sugerencias de venta
- Admin (configuración de la tienda): selector de hasta 6 productos «Sugerir en el tótem».
- `get-totem-online-por-token` devuelve `sugeridos` = esos productos que hoy estén disponibles (mismo filtro del catálogo: activo, vendible, online, no pausado y, con 2.3, con stock), con nombre, foto y precio.
- Storefront, solo en modo tótem: al tocar «Continuar» en el carrito aparece una vez el paso «¿Le sumás algo?» con hasta 4 sugeridos que **no** estén ya en el carrito; botones «Agregar» y «No, gracias» (grande). Si no hay sugeridos válidos, se saltea. No vuelve a aparecer en el mismo pedido. Los productos con variaciones obligatorias abren su ficha en vez de agregarse directo.

### 2.3 Ocultar lo agotado por stock real
- Helper `stockDisponiblePorProducto(ds, ids)`: una sola consulta `SUM` con signo por tipo de `stock_movimientos` activos (misma regla que `getStockActualUnidadBase` de compras), agrupada por producto.
- Solo se aplica si `ocultar_sin_stock = true` y solo a productos con `controla_stock = true` y `tipo` RETAIL o RETAIL_INGREDIENTE (bebidas y reventa). Elaborados, combos y buffet nunca se marcan: su stock no se lleva por unidad.
- Catálogo público (`get-menu-online`, `pedidos-online.handler.ts`): marca `agotado: true` y el storefront lo muestra en gris «Agotado» sin botón (no desaparece, para que la carta no salte). En `crear-pedido-online` se rechaza con `producto_no_disponible:<nombre>` si está agotado (mensaje claro ya existente).
- Se calcula al pedir el catálogo (sin caché nueva); con la base de Don Franco el costo es una consulta agrupada.

### 2.4 Idiomas en el tótem
- Diccionario en el storefront (`core/i18n.ts`) con `es` (base), `pt` y `en` para los textos de la interfaz del tótem: bienvenida, consumo, carrito, sugerencias, checkout, turno, aviso de inactividad, fuera de servicio y mensajes de error. Los nombres y descripciones de productos quedan como están cargados (no se traducen).
- Bienvenida: banderas/botones del idioma si el tótem tiene más de uno en `idiomas`. Al reiniciar por inactividad o después del turno vuelve a español.
- Fuera del modo tótem no cambia nada (la tienda sigue en español).
- Ticket y llamador siguen en español (los lee la caja).

### 2.5 LISTO automático desde el KDS
- En `kds.handler.ts → transicionar`, después de guardar: si `listo_desde_kds` está prendido, se busca el pedido online con `venta_id` = venta del ítem, canal TOTEM (y PICKUP), en EN_PREPARACION. Si **todos** los ítems de comanda de esa venta están en LISTO, ENTREGADO o CANCELADO (y al menos uno no cancelado), el pedido pasa a LISTO por la misma función que usa `avanzar-estado-pedido-online` (se extrae a `avanzarEstadoPedidoOnline(ds, pedidoId, estado, user)` para no duplicar reglas; incluye el paso del Delivery a PARA_ENTREGA).
- Best effort: si falla, se loguea y el KDS sigue funcionando; la caja lo puede marcar a mano como hoy.
- Un recall en el KDS no devuelve el pedido a EN_PREPARACION (el llamador ya lo anunció); queda registrado en el log.

### 2.6 Ticket del tótem en el diseñador
- `PEDIDO_TOTEM` en `TIPOS_DOCUMENTO_TICKET`, entrada en el catálogo (variables: turno, nombre, consumo, ítems, total, RUC, razón social, validez en minutos, fecha) y su muestra.
- `imprimirTicketTotem` arma las mismas líneas de hoy con `MarcasSecciones` y llama `aplicarDiseno(ds, 'PEDIDO_TOTEM', printer, width, ctx, secciones, lines)`. Sin diseño activo imprime exactamente lo de hoy (fallback del motor).

### 2.7 Lista «Tótem por cobrar»
- En Pedidos Online, pestaña/filtro «Tótem por cobrar»: pedidos TOTEM en RECIBIDO del día, ordenados por turno, con minutos desde que se pidió; **en rojo desde los 10 min**; botón «Aceptar (cobrar)» que usa `aceptar-pedido-online` (mismo camino de la fase 1). Búsqueda por número de turno. La bandeja general no cambia.

### 2.8 «Mandar a cocina sin cobrar» por tótem
- Casilla en la página Tótems (default apagada, con aviso «la comida se prepara antes de cobrar»).
- Con la casilla prendida, el pedido TOTEM se materializa al crearse en la caja abierta del puesto (como MESA_QR), va a cocina y aparece en Retiros en curso; no se cancela por vencimiento. El turno, el ticket y el llamador funcionan igual. Si la materialización falla, queda RECIBIDO en la bandeja como hoy.

## 3. Pruebas
- `test:totem` ampliada (nuevos casos):
  - [K] sugeridos: devuelve solo disponibles, máx. 6, excluye pausados y agotados.
  - [L] stock: con `ocultar_sin_stock` y una bebida con stock 0 → catálogo `agotado` y `crear-pedido-online` rechaza; con stock > 0 pasa; producto sin `controla_stock` o elaborado/combo nunca se marca; con el interruptor apagado no cambia nada.
  - [M] KDS: con `listo_desde_kds`, al pasar todos los ítems a LISTO el pedido TOTEM queda LISTO y aparece en el llamador; con un ítem pendiente no; apagado no; un pedido MESA_QR/DELIVERY no se toca.
  - [N] ticket con diseño activo `PEDIDO_TOTEM` usa el diseño; sin diseño, líneas idénticas a las de hoy.
  - [O] `cocina_sin_cobrar`: materializa al crear, no vence; apagado sigue el flujo de la fase 1.
  - [P] lista por cobrar: filtra TOTEM RECIBIDO del día.
  - Migración nueva up → down → up en SQLite y en **Postgres** (copia de Don Franco).
- Regresión (no hay suite propia del KDS: la [M] cubre `transicionar` con un ítem que no es de pedido online y verifica que el ítem se guarda igual aunque falle el paso al pedido): `test:pedidos-online`, `test:pedido-online-materializacion`, `test:mesa-qr`, `test:ticket-disenos-*`, `test:zona-delivery-online`.
- Storefront: build; prueba en la vista previa en tema claro de sugerencias, idioma pt/en y vuelta a es tras inactividad, producto agotado en gris. Admin en modo oscuro: configuración (sugeridos, ocultar sin stock, LISTO desde KDS), Tótems (idiomas, cocina sin cobrar), lista por cobrar en rojo.
- **Cobro y factura real en la vista previa** (toca punto de venta): un pedido con sugerido agregado → aceptar desde «Tótem por cobrar» → cocina marca LISTO en el KDS → llamador → cobrar y facturar con RUC → ENTREGADO → cierre de caja cuadra. Y uno con «cocina sin cobrar».
- Capturas al propietario. `npm run check`, build y `test:all --jobs 3` una vez al final: sin fallas nuevas sobre las 3 de entorno.

## 4. Riesgos y mitigación
| Riesgo | Mitigación |
|---|---|
| Stock mal cargado oculta productos que sí hay | Interruptor apagado por defecto; solo productos con control de stock y sin receta; se muestran «Agotado», no desaparecen; se apaga con un toque |
| LISTO automático anuncia un pedido incompleto | Exige todos los ítems de la venta listos; interruptor apagado por defecto; la caja sigue pudiendo marcarlo a mano |
| Romper el KDS | El paso al pedido online es best effort, fuera de la transacción del ítem, con try/catch; regresión de KDS |
| Diseño del ticket mal armado | Fallback del motor al ticket de fábrica; prueba [N] |
| Cocina sin cobrar → comida sin pagar | Apagado por defecto, aviso en la casilla, decisión por tótem |
| Traducción incompleta | Falta una clave → muestra el texto en español (fallback) |
| Choque con red de convenios (#381) | No toca CxC, CxP, clientes ni convenios |

## 5. Vuelta atrás
- Operativa: apagar `ocultar_sin_stock`, `listo_desde_kds`, `cocina_sin_cobrar`, dejar `idiomas='es'` y vaciar sugeridos; sin diseño activo el ticket es el de siempre.
- Código: revert del squash del PR #382 (fase 1 + 2 juntas). Migración aditiva con `down` probado.

## 6. Entrega
Commits en la misma rama del PR #382 → auditoría del diff → pruebas → CI 4/4 → OK del propietario → squash-merge (una sola alpha con fase 1 y 2). Instalar y prender en Don Franco solo con su OK, después de la prueba con la térmica y la pantalla táctil reales.

## 7. Observaciones de la auditoría del plan (09/12, aprobada) — se aplican al implementar
1. **Migración idempotente:** `up` chequea cada columna antes de agregarla (como la fase 1) y `down` también quita las columnas en SQLite moderno (≥ 3.35, `DROP COLUMN`); la prueba up→down→up corre en las dos bases.
2. **Factura de prueba:** el cobro y la factura se hacen en la vista previa de la estación (base local, timbrado de prueba). Gourmet hoy no emite documentos electrónicos a SIFEN, así que no sale nada fiscal real.
3. **Idiomas con prueba automática:** spec del storefront para `i18n` (clave faltante → español; `reset()` vuelve a `es`) y caso en la prueba de inactividad.
4. **Stock por cantidad:** `crear-pedido-online` rechaza si la cantidad pedida supera el stock disponible (no solo si es 0). Dos tótems con la última unidad: el pedido entra igual que hoy en caja y la caja ve el stock al cobrar (el stock de reventa no se reserva al pedir; se documenta).
5. **LISTO automático idempotente:** `UPDATE … SET estado='LISTO' WHERE id=? AND estado='EN_PREPARACION'`; solo si afectó 1 fila se avisa al llamador. Prueba con dos ítems que pasan a LISTO seguidos → un solo cambio.
6. **Vuelta atrás:** se acepta que el revert es de fase 1+2 juntas (aún no mergeadas); los interruptores apagados dejan la fase 2 inerte. La copia de Don Franco no sale de la estación.
7. **Cocina sin cobrar:** al materializar al crear, el pedido queda EN_PREPARACION (como MESA_QR); así el LISTO automático aplica igual. Cubierto en [O] + [M].
