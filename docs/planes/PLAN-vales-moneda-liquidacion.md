# PLAN — Vales en otra moneda en la liquidación de sueldo

Fecha: 13/12/2026 · Pedido: Gabriel (12/12 23:36, urgente, merge 13/12 17:00) · Rama: `fix/vales-moneda-liquidacion`

## Problema

Al generar la liquidación (`generar-liquidacion-borrador`, `electron/handlers/liquidacion-sueldo.handler.ts` paso 5) y la liquidación final
(`liquidacion-final.handler.ts`, paso 1 de descuentos), cada vale/adelanto CONFIRMADO se descuenta con `Number(v.monto)` sin mirar `v.moneda`.
Un vale de R$ 1.600 se descuenta como ₲ 1.600.

Casos en producción (verificados en la base de Don Franco):
- Vale #163 (David, R$ 1.600) → liquidación #36 (pagada): descontado ₲ 1.600.
- Vale #237 (Reinilda, R$ 94,89) → liquidación #44 (pagada): descontado ₲ 94,89 (neto con centavos).
- Vale #224 (David, R$ 500) → #40 (anulada); en la #45 se cargó a mano convertido.
- Todas las liquidaciones son en ₲ (moneda_pago_id = 1). Hay 90+ vales en R$ y 3 en USD CONFIRMADOS (sobre todo funcionarios 17 y 19, que no tienen liquidaciones).
- `vales.cotizacion` está NULL en todos los vales: no hay cotización guardada en el vale.

## Cambio

1. Helper nuevo `convertirMontoValeALiquidacion(dataSource, vale, monedaDestino)` en `electron/utils/moneda.utils.ts`:
   - Misma moneda → monto tal cual, sin observación.
   - Otra moneda → tasa con `getCotizacionBidireccional(origen, destino)` (la que ya usan pagos mixtos de CPP desde #332: `compraLocal` de Monedas → Cotizaciones vigente).
   - Redondea a los `decimales` de la moneda destino (0 en ₲).
   - Devuelve `{ monto, cotizacion, observacion }` con la observación «R$ 1.600,00 × 1.000 = ₲ 1.600.000 (cotización compra local al generar)».
   - Sin cotización cargada → error claro: «Falta la cotización R$ → ₲ para descontar el vale #N. Cargala en Monedas → Cotizaciones y volvé a generar.» (bloquea la generación: es mejor que descontar mal).
   - No se usa `vales.cotizacion`: es la conversión del débito a la cuenta bancaria (vale → moneda de la cuenta), no a la moneda de pago, y está vacía en producción.
2. `liquidacion-sueldo.handler.ts` paso 5: cargar `v.moneda` (leftJoinAndSelect) y la moneda de pago de la liquidación; crear el ítem con el monto convertido y la observación (moneda original y cotización a la vista en el ítem).
3. `liquidacion-final.handler.ts` paso 1: igual, con la moneda de la liquidación final (`funcionario.monedaSalario`); la descripción suma la moneda original.
4. Nada cambia al pagar/anular: el vale pasa a DESCONTADO/CONFIRMADO igual que hoy (la deuda del vale es el vale entero).

Sin migraciones. Pantalla: el detalle de la liquidación muestra debajo de la descripción del vale la observación con la moneda original y la cotización (antes la observación no se mostraba).

## Datos ya pagados (no se tocan en este PR)

Liquidaciones #36 (David) y #44 (Reinilda) están pagadas: no se modifican. Propuesta al propietario, solo con su OK: en la liquidación de diciembre de cada uno, un ítem manual DESCUENTO «Diferencia vale #163 R$ 1.600 (liq. #36)» = R$ 1.600 × cotización − ₲ 1.600, y lo mismo para #237. Montos y cotización los decide Gabriel.

## Pruebas

- Nuevo `scripts/test-vales-moneda-liquidacion-e2e.ts` (`npm run test:vales-moneda-liquidacion`, SQLite en memoria como los demás e2e de RRHH):
  1. Vale en ₲ → se descuenta igual que antes.
  2. Vale R$ 1.600 con cotización 1.000 → ítem ₲ 1.600.000, observación con R$ y la cotización.
  3. Vale R$ 94,89 → redondeo a ₲ entero (94.890).
  4. Vale en R$ sin cotización cargada → la generación falla con el mensaje y no deja ítems a medias (rollback).
  5. Liquidación final con vale en R$ → descuento convertido.
- Regresión: `test:funcionario-vales`, `test:aguinaldo-separado`, `test:liquidacion-descuento-cpc`, `test:conversion-moneda`.
- `npm run build`, `check` y `test:all` (en paralelo, 3 suites): sin fallas nuevas respecto de develop.
- Prueba de interfaz en la copia de Don Franco (modo oscuro): generar el borrador de un funcionario con un vale en R$ y captura del ítem.
- No toca cobro, factura ni punto de venta.

## Riesgos

- La cotización vigente en producción es la de Monedas → Cotizaciones (R$ compra local 1.000, actualizada el 21/07). Si está vieja, el descuento sale con esa tasa: se muestra en el ítem para que RRHH la vea y, si hace falta, actualice la cotización y regenere el borrador.
- Un funcionario con vales en moneda extranjera y sin cotización no puede generar la liquidación hasta que la carguen (a propósito).
- La liquidación final descuenta vales «solo si caben completos»: ahora con el monto real, un vale grande puede no caber y quedar abierto (comportamiento correcto).

## Vuelta atrás

Revert del squash-merge por PR (sin migraciones ni datos que deshacer). Los borradores generados con el cambio se pueden regenerar.
