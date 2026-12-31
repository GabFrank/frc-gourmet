# PLAN: préstamos y consumos a crédito se cortan por el mes de pago

## Problema
Desde el PR #378 (alpha.191) una liquidación tiene «mes de pago» (`periodo`) y «mes trabajado» (`periodoTrabajado`).
`generar-liquidacion-borrador` calcula `fechaFin` con el mes trabajado y la usa para TODO, incluidas las deudas
que se descuentan: cuotas de préstamo (paso 6) y cuotas de consumo a crédito (paso 11), filtradas por
`fechaVencimiento <= fechaFin`.

En Don Franco (07/12/2026) el sueldo de noviembre se paga en diciembre (pago 2026-12, trabajado 2026-11):
- la cuota #5 del préstamo «COMPRA MOTO» de Ester (₲ 488.000, vence en diciembre) quedó afuera;
- los consumos de diciembre de David (₲ 67.000) y Fermina (₲ 60.000) también.
Antes del #378 (periodo 2026-12) entraban. El préstamo se corre un mes en forma permanente.
Un ítem manual no sirve: no queda ligado a la cuota (CPP_CUOTA), así que al pagar la cuota sigue abierta y se
descontaría dos veces.

## Decisión (propietario, 07/12: «Descontarla ahora y ajustar Gourmet»)
Lo que se GANA en el mes (horas extra, bonos, penalizaciones, comisiones) sigue por el mes trabajado.
Lo que se DEBE (cuotas de préstamo y de consumo a crédito) se corta por el fin del MES DE PAGO: se descuenta todo
lo vencido hasta el último día del mes en que se paga, igual que antes del #378.
Sin mes trabajado no cambia nada (fin del mes de pago = fin del período, como siempre).

## Cambio
`electron/handlers/liquidacion-sueldo.handler.ts`, `generar-liquidacion-borrador`:
- `const { fechaFin: fechaFinPago } = getPeriodoBounds(periodo);`
- paso 6 (préstamo) y paso 11 (CPC): `c.fechaVencimiento <= fechaFinPago` en vez de `fechaFin`.
- `fechaInicio/fechaFin` de la liquidación y el resto de los pasos, sin cambios. Sin migración.

## Pruebas
- `scripts/test-liquidacion-descuento-cpc-e2e.ts`: sección nueva [G]: funcionario con cuotas de préstamo y de
  consumo que vencen en nov-2026, dic-2026 y ene-2027; generar pago 2026-12 / trabajado 2026-11 → entran nov y dic,
  no ene; aprobar y pagar → las cuotas de préstamo de nov y dic quedan PAGADAS y las CPC COBRADAS.
- Suites relacionadas: test:liquidacion-descuento-cpc, test:aguinaldo-separado, test:funcionario-vales.
- build y check; test:all (3 en paralelo) sin fallas nuevas respecto de develop; CI verde.
- No toca cobro de ventas, facturación ni punto de venta.

## Después del merge (con OK del propietario)
Cuando Don Franco tenga la alpha nueva, regenerar por API el borrador #37 de Ester (pago 2026-12, trabajado 2026-11,
sin aguinaldo) y los de David (#40) y Fermina (#39) para que entren sus consumos de diciembre; verificar.
Hasta entonces no pagar el sueldo de Ester.

## Riesgos y vuelta atrás
- Riesgo: neto más bajo de lo esperado si hay muchas deudas de diciembre; el tope de neto ≥ 0 de CPC sigue vigente
  y las cuotas de préstamo ya entraban así antes del #378.
- Vuelta atrás: revert del PR (una línea por paso); no hay datos migrados. Los borradores se regeneran.
