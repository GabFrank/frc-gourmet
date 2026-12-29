# PLAN #411 — Numeración de factura sin repetir y cabecera con lista blanca

Base: rama del PR #417 (encima de #410). Sale de las auditorías del #410.

## Problema
1. No hay UNIQUE sobre `(timbrado_detalle_id, numero_factura)`. El #410 bloquea la fila del timbrado en Postgres al numerar, pero un `numeroManual` (pre-impreso: el número de la hoja física) puede repetir un número ya emitido en el mismo punto.
2. `create-factura` arma la cabecera con una lista de campos **excluidos**: todo lo demás del payload pasa (por ejemplo `fecha` para fechar para atrás, o `tipoFacturacion` distinto del sistema).

## Cambio
- **Servidor (`create-factura`)**: antes de guardar, si el número (manual o automático) ya existe en una factura **no ANULADA** del mismo `timbrado_detalle`, rechaza con «El número 001-001-0000123 ya está usado en otra factura». Va después del `FOR UPDATE` del timbrado (Postgres), así dos emisiones a la vez no pasan las dos. Un rechazo no consume número.
  - Las ANULADAS no cuentan **solo en PRE_IMPRESO**: en el local se anula una factura cargada mal y se vuelve a emitir con la misma hoja pre-impresa (no se imprimió). Si el propietario prefiere que tampoco se reuse una anulada, es cambiar el filtro.
- **Lista blanca de cabecera**: solo se toman del payload `venta`, `cliente`, `plantilla`, `moneda`, `tipoCambio`, `condicionVenta`, `nombreCliente`, `ruc`, `direccion`, `email`, `descuento`, y los importes (`gravada10`, `gravada5`, `exenta`, `iva10`, `iva5`, `total`) solo para la llamada vieja sin `items`. `fecha` la pone el servidor (ahora). `tipoFacturacion` sale de `FacturacionConfig` (si no hay config, PRE_IMPRESO, como el diálogo). Importes ya salen de las líneas (#240).
  - Llamada vieja sin `items`: conserva los importes del payload (compatibilidad, igual que hoy).
- **Migración `1797700000000-FacturaNumeroUnico`** (PG y SQLite): índice único parcial `UQ_factura_numero_activo` sobre `(timbrado_detalle_id, numero_factura) WHERE numero_factura IS NOT NULL AND timbrado_detalle_id IS NOT NULL AND estado <> 'ANULADA'`. **Antes de crearlo cuenta duplicados**: si hay, no crea el índice, deja `console.warn` con los pares y la migración termina bien (no puede tumbar el arranque de Don Franco). La validación del servidor igual protege. La copia local de Don Franco (donfranco_copia) no tiene duplicados.
  - Timestamp elegido después de las migraciones de #407 (1797604418835) y #409 (1796300000000).

## Pruebas
- `test:factura-numeracion` (nuevo, SQLite y PG): número manual repetido → rechazo sin consumir número; número de una ANULADA → se permite; dos facturas automáticas seguidas no repiten; `fecha` y `tipoFacturacion` del payload se ignoran; migración crea el índice y, con duplicados sembrados, no falla y no lo crea; el índice rechaza un insert duplicado directo.
- `test:factura-items-venta`, `test:factura-iva-aviso`, `test:factura-cliente-e2e`, `test:roles-pdv-e2e` siguen verdes.
- check, test:all (línea base), prueba real cobrando y facturando en copia de Don Franco (emitir y luego intentar el mismo número manual → mensaje de rechazo), capturas.

## Auditoría del plan (27/12, 1 agente): APROBADO CON OBSERVACIONES — aplicadas
- Si la migración encuentra duplicados y hace `return`, TypeORM la marca ejecutada y el índice no se crearía nunca → el índice se suma a `asegurarIndicesOpcionales()` (`indices-opcionales.ts`), que corre en cada arranque y nunca lanza (mismo patrón que la caja única abierta).
- La lista blanca incluye los importes para la llamada vieja sin `items`.
- `FacturacionConfig` se lee con `order: { id: 'ASC' }`, como `get-facturacion-config`.
- Reusar el número de una ANULADA solo en PRE_IMPRESO; en AUTO_IMPRESO y ELECTRONICA cuenta también la anulada (el índice parcial excluye anuladas: la regla más estricta queda en el servidor).

## Auditoría del diff (27/12, 1 agente): APROBADO CON OBSERVACIONES — aplicadas
- Postgres: `test:factura-numeracion` 14/14 corrido con FRC_TEST_PG=1 (el auditor no tenía PG).
- Mensaje del rechazo alineado con el plan («ya está usado en otra factura»).
- En AUTO_IMPRESO/ELECTRONICA la regla de no reusar una anulada la protege solo el servidor (el índice excluye anuladas): decidido así.
- Test [C]: el update por número filtra también por punto.
