# PLAN #325 + #240 — Factura desde el cobro: adicionales, descuento, envío y validación de ítems

Pedido: noche de issues del 26/12/2026 (propietario: «esta noche/madrugada vamos a atacar todas las issues»).

## Problema
1. **#325 (precarga):** `FacturarDialogComponent.prefillFromData` precarga cada ítem con `precioVentaUnitario` solamente. No suma `precioAdicionales`, no resta `descuentoUnitario` y no agrega el `costoDelivery` de la venta. La factura sale por menos que lo cobrado (venta 8191: ₲ 112.000 cobrados, factura ₲ 102.000).
2. **#240 (servidor):** `create-factura` guarda los `FacturaItem` como vienen: no verifica que el `ventaItem` referenciado sea de esa venta ni que esté `ACTIVO`, y confía en los totales y el IVA del payload.

## Datos de producción (solo lectura, 26/12 22:40)
- 828 facturas no anuladas con venta. 365 con total distinto al de la venta (ítems ACTIVO + envío).
- 161 por menos (₲ 16.082.290 en total): el bug de #325 más facturas parciales.
- **204 por más**: casi todas «CONSUMISION» (modo resumido) con monto escrito a mano, a veces sobre ventas CANCELADAS (venta usada solo como vehículo para emitir). Es práctica diaria del local.
→ **Decisión de diseño:** NO se pone un tope «total de factura ≤ total de la venta» en el servidor: frenaría la operación diaria y es una regla de negocio que decide el propietario (anotado en la issue; aviso enviado). Se valida lo que es inequívocamente un error.

## Cambios
### Frontend (`facturar-dialog.component.ts`)
- Precarga: `precioUnitario = Number(precioVentaUnitario) + Number(precioAdicionales) − Number(descuentoUnitario)` (Number() por los decimales string de Postgres), nunca negativo.
- Descripción: si hay adicionales, se agregan sus nombres (`VentaItemAdicional` si viene cargado) entre paréntesis o « + ADIC.»; si no vienen las relaciones, solo el nombre (no se pide nada extra al servidor).
- Envío: si `data.venta.costoDelivery` (o `data.costoDelivery`) > 0, una línea «COSTO DE ENVÍO», cantidad 1, IVA 10, sin producto ni ventaItem.
- Helper puro exportado `precioUnitarioFacturable(item)` en `src/app/shared/utils/` (o junto al diálogo) para testearlo sin Angular.

### Servidor (`create-factura`, dentro de la transacción)
- Si la factura trae `venta` (id): para cada ítem con `ventaItem.id`:
  - debe existir, pertenecer a esa venta y estar `ACTIVO` → si no, error claro (`El ítem X no es un ítem activo de la venta N`).
  - sin `ventaItem` repetido en la misma factura; `cantidad` ≤ cantidad del ítem de venta.
- Si un ítem trae `ventaItem` pero la factura no trae venta → error (ítem de una venta sin venta).
- Recalcula en el servidor `item.total = cantidad × precioUnitario` (redondeo a 2) y en la factura `gravada10/gravada5/exenta`, `iva10 = round(g10/11)`, `iva5 = round(g5/21)` y `total = g10+g5+ex − descuento`, con la misma fórmula del diálogo. Solo si vienen `items` (compatibilidad: una llamada sin ítems conserva los totales del payload, como hoy).
- Sin tope de total contra la venta (ver decisión).
- `ensurePermission('FACTURACION_EMITIR')` ya existe: sin cambios.

## Pruebas
- `scripts/test-factura-items-venta.ts` (`npm run test:factura-items-venta`), SQLite y Postgres si hay `FRC_TEST_PG`:
  - [A] helper: unitario 90.000 + adicional 10.000 − descuento 5.000 = 95.000; strings de PG; negativo → 0.
  - [B] feliz: venta con pizza+adicional+descuento+envío → factura con el mismo total que la venta; IVA recalculado.
  - [C] ítem CANCELADO → rechazo; [D] ítem de otra venta → rechazo; [E] ventaItem repetido / cantidad mayor → rechazo; [F] ventaItem sin venta → rechazo.
  - [G] CONSUMISION a mano por más que la venta → se emite (no se frena la práctica actual).
  - [H] totales del payload mentirosos → se guardan los recalculados.
  - Rechazo no consume número del timbrado (rollback).
- Suites relacionadas: factura-cliente, ticket-venta, pedidos-online.
- `npm run build`, `npm run check`, test:all (no sumar fallas a la línea base).
- **Prueba real** en una copia de Don Franco (PG): cobrar una venta con pizza + adicional + descuento + delivery desde el PdV y facturar desde el diálogo; factura = cobrado. Captura en modo oscuro al propietario.

## Riesgos
- Un llamador externo que mande `ventaItem` de ítems ya cancelados ahora recibe error (es lo buscado).
- Recalcular totales: si alguien dependía de totales distintos a la suma de líneas, cambia lo guardado. Con el diálogo actual coinciden (misma fórmula).

## Auditoría del plan (26/12, 2 agentes): APROBADO CON OBSERVACIONES — aplicadas al implementar
- Cabecera sin campos del servidor (`id`, `items` en cascada, `estado`, `numeroFactura`, `numeroCompleto`, `cdc`, anulación): se borran antes del `create`. Líneas armadas solo con campos permitidos.
- Rechazos básicos: cantidad ≤ 0, precio negativo, IVA ∉ {0,5,10}, descuento < 0 o > suma de líneas.
- Envío: el cobro pasa `costoDelivery` (incluye el de la zona en ventas viejas) y el diálogo lo lee primero.
- Descuento/aumento global F9: el cobro pasa el neto; descuento → campo descuento; recargo → línea «RECARGO».
- Postgres: `FOR UPDATE` sobre `timbrado_detalles` (numeración) y sobre los `venta_items` vinculados.
- Descripción de adicionales: `VentaItem` no tiene la relación, queda solo el nombre del producto.
- Documentado: tope de cantidad por factura, no acumulado; la venta CANCELADA no se rechaza (caso CONSUMISION); el cliente se crea aunque la factura falle (fuera de la transacción, preexistente); IVA sobre el bruto antes del descuento global (preexistente, para el propietario); moneda extranjera no se convierte.
- Fuera de alcance → issue aparte: índice UNIQUE (timbrado_detalle_id, numero_factura) y `updateVentaItem` que cancela ítems ya facturados sin aviso.

## Auditoría del diff (26/12, 2 agentes): APROBADO CON OBSERVACIONES — aplicadas
- Postgres: `FOR UPDATE` de la venta antes que sus ítems (mismo orden que la cancelación de venta, sin deadlock).
- Con `items` vacío, los importes de la cabecera quedan en 0 (no se toman del payload). Test [M].
- `isFinite` en cantidad y precio. Test [K] precio infinito.
- Vista previa/impresión con `totalLineaFactura` (mismo redondeo que lo guardado).
- Ajuste F9 redondeado a los decimales de la moneda principal.
- Para el propietario: el IVA se calcula sobre el bruto, antes del descuento global (ya era así); con F9 en el campo descuento se nota más. Pendiente de decisión.
- Quedan para issue aparte: lista blanca completa de cabecera (`fecha`, `tipoFacturacion`), número manual repetido, UNIQUE de numeración.

## Decisiones del propietario (27/12) — cambios aparte, después del merge de este PR
- **IVA con descuento global:** prorratear el descuento global entre los ítems (proporcional al neto de cada línea, respetando la tasa 10 % / 5 % / exenta, residuo de redondeo en la línea mayor) para que la factura refleje lo cobrado. Va en `factura-totales.util.ts` + precarga + validación del handler. Prueba real cobrando y facturando.
- **Factura mayor que la venta:** solo avisar, sin bloquear. Aviso en el diálogo (venta, factura, diferencia; también si la venta está CANCELADA) y registro en el log del servidor; el servidor no rechaza.
