# PLAN — Liberar el crédito del funcionario al generar el borrador de liquidación

Decisión de Gabriel (10/12/2026, reconfirmada el 12/12 en el grupo «Saas FRC»): el crédito del
funcionario se libera **al generar el borrador** de la liquidación, por lo que entra en el
descuento; no hay que esperar al pago. Comercial ya lo hizo (#765). Esto lo lleva a Gourmet.

## Problema (develop, verificado en el código)
- El crédito disponible se calcula como `limite_credito − Cliente.saldoActual − reservadoWeb`
  (`electron/utils/credito-tienda.utils.ts › estadoCreditoCliente`, y el control del cobro a
  crédito del PdV en `cuentas-por-cobrar.handler.ts › cobrar-venta-credito`).
- Al generar el borrador, las cuotas de CPC del funcionario se toman con ítems `CREDITO_CONSUMO`
  (`liquidacion-sueldo.handler.ts`, paso 11) y quedan reservadas (`cuota.liquidacion_id`), pero
  `saldoActual` recién baja al **pagar** la liquidación (`cobrarCuotaCpcEnLiquidacion`).
- Resultado: entre el día 1 y el pago el funcionario sigue con el crédito ocupado y no puede
  consumir aunque esa deuda ya está en su recibo.

## Solución (solo lectura del estado; sin tocar datos ni saldos)
Nuevo helper `comprometidoEnLiquidacion(m, clienteId)` en `credito-tienda.utils.ts`:
suma de `liquidacion_items.monto` con `referencia_tipo = 'CPC_CUOTA'` (automáticos y manuales)
cuya liquidación está en **BORRADOR o APROBADA**, y cuya cuota es de una CPC ACTIVA de ese
cliente y sigue PENDIENTE/PARCIAL. Se usa el monto del ítem (no el de la cuota), así un
descuento parcial libera solo esa parte.

`credito usado = max(0, saldoActual − comprometidoEnLiquidacion)` en:
1. `estadoCreditoCliente` (tienda web, tótem, aceptar pedido a cuenta).
2. `cobrar-venta-credito` (PdV): el control del límite y el mensaje «Disponible».
3. Lo que muestra el diálogo de cobro a crédito del PdV y la ficha del cliente: el backend
   devuelve `comprometidoLiquidacion` junto al cliente donde el diálogo ya lee `saldoActual`,
   para que el disponible que ve el cajero sea el mismo que valida el servidor.

Por qué así y no bajando `saldoActual` al generar:
- `saldoActual` sigue siendo la deuda real (lo que muestran reportes, pago consolidado y caja
  mayor); la compra figura cobrada recién al pagar, igual que en Comercial.
- Rearmar o anular el borrador vuelve a ocupar el crédito solo (el ítem desaparece o la
  liquidación pasa a ANULADA); no hay que revertir nada.
- Al pagar, la liquidación pasa a PAGADA y deja de sumar; `saldoActual` baja por el camino de
  siempre: sin doble descuento.

**Riesgo aceptado (lo mismo que en Comercial):** si después del borrador el funcionario vuelve a
consumir y la liquidación se anula, puede quedar por encima del límite. Es el costo de la
decisión; se avisa en el control (sin bloquear el pago ni la anulación).

Red de convenios (#392, aparte): la vendedora ya repone el crédito al recibir DESCUENTO_APLICADO,
que la empleadora manda al generar el borrador. No cambia.

### Ajustes de la auditoría del plan (12/12)
- Por cuota se toma `min(Σ ítems de esa cuota, monto − montoCobrado)`: un cobro parcial por
  otra vía después del borrador no libera de más.
- Deduplicación por cuota: si la misma cuota está en ítems de más de una liquidación
  BORRADOR/APROBADA (manuales o de otro período), cuenta una sola vez, acotada a su saldo.
- Inventario completo: grep de todos los usos de `saldoActual` / `limite_credito` /
  `estadoCreditoCliente` / `reservadoWeb` (PdV, delivery, PWA mozos, tienda, tótem, ficha) y
  cada uno pasa por el helper o queda listado como solo informativo.
- Pago: se verifica que el paso a PAGADA y la baja de `saldoActual` van en la misma
  transacción (`pagar-liquidacion`), con prueba.
- Exceso tras anular: la anulación devuelve una advertencia con los clientes que quedan por
  encima del límite, y la ficha del cliente lo marca.

## Pruebas
- Unitarias del helper (SQLite): borrador, aprobada, pagada, anulada, ítem parcial, ítem manual,
  cuota ya cobrada, CPC cancelada.
- E2E de la suite de liquidación: generar borrador → el disponible sube por lo descontado;
  vender a crédito hasta el nuevo disponible pasa, un guaraní más se rechaza; rearmar con menos
  neto → el disponible baja; anular → vuelve; pagar → `saldoActual` baja y el disponible no se
  duplica.
- **Cobro real (toca el PdV):** en la copia de Don Franco (`donfranco_copia`), un funcionario
  con convenio al tope: generar su borrador y cobrar a crédito en el PdV de la vista previa,
  con capturas en modo oscuro. Y la tienda web/tótem a cuenta con el mismo cliente.
- Gates: build, check, test:all (sin sumar fallas a la línea base).

## Vuelta atrás
Cambio de código puro, sin migración ni datos: revertir el squash-merge y sale la alpha
siguiente con el comportamiento anterior.

## Rama
`bot/ceo-frc-gourmet/feat-credito-libre-borrador` desde develop, independiente de la red.
