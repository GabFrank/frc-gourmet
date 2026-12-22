# PLAN: aguinaldo con monto a mano, pago parcial y mixto, y pagos hechos por fuera

**Pedido:** Gabriel, 22/12/2026. **Plazo:** instalado en Don Franco antes del 31/12.
**Rama:** `bot/ceo-frc-gourmet/feat-aguinaldo-manual-parcial` desde develop.
Copia de la página del CEO Gourmet «plan-aguinaldo-manual-parcial».

## Qué cambia
1. **Monto a mano:** columnas `monto_manual`, `monto_manual_motivo`, `monto_manual_por_id`, `monto_manual_en` en `aguinaldos`. Monto a pagar = manual si existe, si no el calculado (`montoAPagarAguinaldo`). `fijar-monto-aguinaldo(id, {monto, motivo})` (RRHH_AGUINALDO_APROBAR), motivo obligatorio, no baja de lo pagado; `monto: null` lo quita (sin pagos). Recalcular y aprobar no tocan el manual.
2. **Aguinaldo para cualquiera:** `crear-aguinaldo-manual({funcionarioId, anio, monto, motivo})`, calculado 0, queda APROBADO. Si ya existe el del año, error.
3. **Pago mixto y 4. parcial:** tabla `aguinaldo_pagos` (una línea por pago: fuente, movimiento de caja o banco, monto, fecha, externo, anulado). Estado nuevo PARCIAL. `pagar-aguinaldo(id, {lineas: [...]})`; sin `lineas`, el payload viejo paga el saldo entero. No se paga más que el saldo. `anular-pago-aguinaldo(id, {pagoId?, motivo})` anula una línea o todas y recalcula el estado. `get-aguinaldos` devuelve `montoAPagar`, `montoPagado`, `saldoPendiente` y `pagos[]`.
5. **Pagos hechos por fuera:** `marcar-aguinaldo-pagado-externo(id, {movimientoId | movimientoBancarioId, monto?, observacion?})`, una vez por movimiento; línea `externo`, sin egreso, no pisa el monto. Valida egreso, no enlazado, no anulado, no más que el saldo. `movimientos_bancarios.aguinaldo_id` nuevo. Anular una línea externa solo la desenlaza. Lectura `get-movimientos-aguinaldo-sin-enlazar({anio, texto, desde})`.
6. **Recibo:** muestra monto a pagar, motivo si es manual (con el calculado de referencia), pagos, total pagado y saldo; se emite también en PARCIAL. Reportes anuales con monto a pagar.

- Liquidación de sueldo: el aguinaldo APROBADO incluido usa el monto a pagar; PARCIAL no entra en el sueldo.
- Pantalla RRHH → Aguinaldos: «Nuevo aguinaldo», «Fijar monto», columnas calculado / a pagar / pagado / saldo, pago con varias líneas, «Enlazar pago hecho por fuera».

## Migración `1796200000000-AguinaldoManualParcial`
Aditiva: columnas nullable, tabla nueva, copia de los pagos aparte existentes a `aguinaldo_pagos`. En SQLite reconstruye `aguinaldos` para soltar el CHECK del estado (no admitía PARCIAL); en Postgres la columna es text sin CHECK. `down` borra tabla y columnas.

## Pruebas
- `npm run test:aguinaldo-manual-parcial` (nuevo) y `test:aguinaldo-separado` (ajustado: anular un pago enlazado lo desenlaza).
- Migración sobre copia de la base de Don Franco (Postgres).
- UI en sandbox con capturas. No toca cobro, factura ni PdV.
- build, check y test:all sin fallas nuevas respecto de develop.

## Después de instalar
Backup JSON de `aguinaldos`; crear o fijar los 15 aguinaldos con los montos decididos (motivo «Monto decidido por Gabriel 22/12») y enlazar los pagos «AGUINALDO 2026 – Nombre».
