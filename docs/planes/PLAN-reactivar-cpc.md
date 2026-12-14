# PLAN — `reactivar-cuenta-por-cobrar` (#380)

Revertir la cancelación de una cuenta por cobrar (CPC) sin scripts a mano.
Caso real: 12 CPC del convenio 1 canceladas por error el 17-18/11 (ya
reactivadas a mano el 07/12 — **no se tocan datos de producción**).

## Alcance
1. `electron/handlers/cuentas-por-cobrar.handler.ts`
   - Helper `reactivarCpcEnTx(manager, cpc, motivo, cu)`, inverso de `cancelarCpcEnTx`:
     - CPC → `ACTIVO`; `fechaCancelacion` y `motivoCancelacion` → null;
       `observacion` += `REACTIVADA dd/mm/aaaa: <motivo>`; `updated_by` = usuario.
     - Cuotas `CANCELADO` con `monto_cobrado = 0` → `PENDIENTE`
       (helper `reactivarCuotasCanceladasDeCpc` en `electron/utils/cpc-cuotas.utils.ts`).
     - `ajustarSaldoCliente(+montoTotal)` (mismo lock que la cancelación).
     - `MovimientoCliente` `AJUSTE_POSITIVO` por `montoTotal`, `cuentaPorCobrarId`,
       observación `REACTIVACION CPC #id - <motivo>`, `registradoPor` = usuario.
       El AJUSTE_NEGATIVO de la cancelación queda (traza).
   - Validaciones (comunes): estado = `CANCELADO`, `montoCobrado = 0`, motivo
     obligatorio; si la CPC viene de una venta (`ventaId`) y esa venta está
     `CANCELADA`, error (no se revive la deuda de una venta anulada). En Postgres,
     `SELECT … FOR UPDATE` de la CPC y relectura de estado/cobrado.
   - Handler `reactivar-cuenta-por-cobrar` `{ id, motivo }`.
   - Handler `reactivar-cpc-lote` `{ ids, motivo, simular?, esperado? }`: **solo por
     `ids`** (no por cliente: reactivar «todas las canceladas de un cliente»
     revive deudas viejas). Misma forma que `cancelar-cpc-lote`: una transacción,
     `simular` deshace, la real exige `esperado {cantidad,total}` igual; tope 2000;
     `saltadas` con razón `NO_EXISTE` / `NO_CANCELADA` / `CON_COBROS` / `VENTA_CANCELADA`.
   - Permiso: se reutiliza `CPC_CANCELAR` (quien puede cancelar, puede deshacer).
     Sin permiso nuevo → sin migración ni seed.
2. Exposición: `preload.ts`, `repository.service` (abstract) / `-ipc` / `-http`
   (stub igual a cancelar), mapas `api-channel-map.generated.ts` (web y mobile) con
   `npm run generate:web-api`. `/api/rpc` no lo bloquea (verificar `rpc-router.ts`).
3. UI: en la lista de CPC, ítem «Reactivar» en el menú de la fila si
   `estado === 'CANCELADO'` y `montoCobrado == 0`, con `PromptDialog` de motivo
   obligatorio; snackbar y recarga.
4. Docs: `domains/financiero-cpp-cpc.md`, `handlers-index.md`, guía API (página).

## Fuera de alcance
Reactivar CPC con cobros; permiso propio `CPC_REACTIVAR` (si el propietario lo
quiere separado, es un cambio chico con migración aparte); tocar las 12 de nov.

## Pruebas
- `scripts/test-cpc-reactivar-e2e.ts` (SQLite y Postgres si hay `PG_TEST_URL`,
  como los tests CPC existentes) + script `test:cpc-reactivar`:
  cancelar → reactivar deja `saldoActual`, `saldoPorMovimientos`, estado de CPC y
  cuotas iguales al original; reactivar dos veces falla; CPC con cobros falla;
  CPC de venta CANCELADA falla; sin motivo falla; sin permiso falla; lote: simular
  no cambia nada, `esperado` distinto aborta sin cambios, real ok con saltadas.
- Regresión: `test:cpc-lote`, `test:cpc-cancelada-cuotas`.
- `ng build`, `npm run check`, `test:all` (sin fallas nuevas vs línea base: 6).
- UI en la copia de Don Franco (oscuro): cancelar y reactivar desde el menú; captura.
- No toca cobro, factura ni PdV.

## Auditoría del plan (14/12, aprobado con observaciones) — cómo quedó
- Altas: solo se reactivan CPC canceladas a mano (traza `CANCELACION CPC #id -` > `REACTIVACION CPC #id -`): las que cancela la anulación o edición de la venta dan `OTRA_CANCELACION`. Venta con otra CPC no cancelada → `VENTA_CON_OTRA_CPC`.
- Media FOR UPDATE: en los dos handlers. Baja ventaId: va en el AJUSTE_POSITIVO.
- Media límite de crédito / bloqueo: no se valida (es restaurar una deuda real); documentado.
- Media cuotas ya pasadas por liquidación/convenio: las canceladas no se descontaron, así que volver a PENDIENTE las deja para el próximo descuento; documentado.
