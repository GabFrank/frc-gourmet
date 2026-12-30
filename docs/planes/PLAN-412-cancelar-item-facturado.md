# PLAN #412 — Cancelar un ítem que ya está en una factura emitida

## Problema
`updateVentaItem` cancelaba ítems sin mirar si tenían una línea (`FacturaItem.ventaItem`)
en una factura EMITIDA. La venta quedaba por menos que la factura y nadie se enteraba.

## Decisión del propietario (27/12/2026)
**Permitir con aviso y registro** (no bloquear). La factura no se toca: si corresponde,
se anula y se vuelve a emitir desde Facturación.

## Cambio
- `electron/utils/venta-item-facturado.utils.ts`: `facturasEmitidasDelItem` (facturas
  EMITIDAS con una línea vinculada al ítem; las ANULADAS no cuentan) y
  `historialConCancelacionFacturada` (agrega al `historialCambios` del ítem
  `{accion: 'CANCELADO_CON_FACTURA_EMITIDA', usuarioId, usuario, facturas, fecha}`).
- `updateVentaItem`: solo cuando el ítem **pasa** a CANCELADO (no si ya lo estaba)
  busca las facturas; si hay, registra en el historial, deja un `console.warn` en el
  log del servidor y devuelve `avisoFactura: {mensaje, facturas}` en la respuesta.
  Sin factura emitida, el comportamiento es el de siempre.
- PdV (`cancelItem` y cancelar venta entera): si la respuesta trae `avisoFactura`,
  snackbar de 12 s con el mensaje y los números de factura (uno solo aunque sean
  varios ítems).
- Sin migración ni permisos nuevos. No cambia el contrato para quien no lee
  `avisoFactura`.

## Pruebas
- `npm run test:cancelar-item-facturado` (SQLite): emitida → cancela + aviso +
  registro; repetir no duplica; sin factura y con factura anulada → sin aviso;
  editar sin cancelar → sin aviso; historial roto tolerado.
- `test:all` sin fallas nuevas respecto de develop.
- Prueba real en una copia de Don Franco: cobrar y facturar una venta, cancelar un
  ítem facturado en el PdV y ver el aviso y el registro (captura).
