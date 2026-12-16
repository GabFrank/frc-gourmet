# PLAN — Comanda liberada con su venta todavía abierta (venta 13291)

## Problema (producción, 15/12/2026)
Venta 13291 (comanda 049, ₲ 182.000) quedó ABIERTA, sin pagos, en una comanda DISPONIBLE (verde):
no aparecía en Mesas/Comandas para cobrarla, solo en Últimas ventas, y trabó el cierre de la caja 274.
El cajero la terminó cancelando para poder cerrar.

## Causa raíz (código, `pdv.component.ts`)
1. `openDelivery()` → resultado `editItems` (cargar un delivery en el PdV para editarle ítems) pone
   `deliveryActual`, `ventaRapidaActual = venta del delivery` y `selectedMesa = null`, pero **no limpia
   `selectedComanda`**. La comanda que estaba seleccionada sigue «seleccionada» por debajo.
2. Al cobrar (`cobrarVenta` → `afterClosed`), en `cobroRapido` (F2) o en `cancelarVenta` se opera
   sobre `ventaRapidaActual` (el delivery), y después `if (this.selectedComanda) cerrarComandaActual()`
   **cierra la comanda ajena**, con su venta todavía ABIERTA adentro.
3. El backend `cerrarComanda` no valida nada: pone la comanda DISPONIBLE aunque tenga una venta ABIERTA.

Bug de abril; no viene de las alphas 200–205 (ese código no cambió).

## Cambio
- **A (causa):** `openDelivery` → `editItems` también pone `selectedComanda = null` (y limpia el nombre de
  cliente del form de la comanda anterior).
- **B (frontend, defensa):** en los tres caminos (cobro, F2, cancelar), la comanda se cierra solo si la
  venta que se acaba de cerrar es la suya: `debeCerrarComanda(selectedComanda, ventaId)` = hay comanda y
  (su venta local es esa venta o no tiene venta local cargada). Función pura en
  `src/app/pages/ventas/pdv/pdv-comanda.util.ts`.
- **C (backend, defensa final):** el handler `cerrarComanda` rechaza con
  `COMANDA_TIENE_VENTA_ABIERTA` si existe una venta ABIERTA con `comanda_id` = esa comanda, dentro de la
  misma transacción y candado. Solo el handler IPC/RPC; `cerrarComandaEnTx` (lo usa la transferencia, que
  mueve la venta antes) no cambia. Los tres caminos del PdV ya pasaron la venta a CONCLUIDA/CANCELADA antes
  de llamar, así que el flujo normal no se ve afectado. En el PdV el error queda en el `catch` de
  `cerrarComandaActual` y ahora muestra un aviso («La comanda tiene otra cuenta abierta: no se liberó»)
  en vez de solo loguear.
  El otro llamador, «Liberar comanda» del celular (`mesa-detalle.page.ts`), ya cancela la venta antes de
  llamar a `cerrarComanda`: sigue funcionando igual.
- Sin migraciones, sin cambios en cobro, factura ni montos.

## Cómo se prueba
- Script nuevo `scripts/test-comanda-huerfana.ts` (`npm run test:comanda-huerfana`, entra en test:all):
  SQLite con migraciones + handlers reales: (1) `cerrarComanda` con venta ABIERTA → rechaza y la comanda
  sigue OCUPADO; (2) con la venta CONCLUIDA → cierra; (3) CANCELADA → cierra; (4) comanda sin venta → cierra;
  (5) `debeCerrarComanda` casos (misma venta, otra venta, sin venta local, sin comanda).
- Suites relacionadas: transferencia-pdv, mesa-una-venta-abierta, comanda-armado, sse-mesas-auditoria.
- build + check + test:all: no suma fallas a las de develop.
- **Prueba real (toca el PdV/cobro):** en la copia de Don Franco, reproducir el caso: abrir comanda con
  ítems → abrir delivery, editar ítems, cobrarlo y facturarlo → la comanda sigue OCUPADA con su venta;
  después cobrar y facturar la comanda → se libera. Capturas al propietario.

## Riesgos
- Si en algún camino no previsto se cerrara la comanda antes de concluir su venta, ahora no se libera y
  sale un aviso: es lo correcto (antes quedaba la venta huérfana). Se puede liberar cobrando o cancelando.
- Ventas ya huérfanas: hoy no hay ninguna abierta. Si apareciera, abrir otra vez esa comanda la recupera
  (`getComandaWithVenta` la vuelve a enganchar).

## Vuelta atrás
Revert del squash-merge por PR. No hay datos ni migraciones que deshacer.

## Observaciones de la auditoría del plan (aplicadas al implementar)
- Inventario de llamadores de `cerrarComanda`: PdV escritorio (`cerrarComandaActual`, 3 caminos), celular
  «Liberar comanda» (cancela antes), RPC `/api/rpc` (mismo handler), y los tests `transferencia-pdv` (10c,
  ajustado para cobrar la venta antes) y `roles-pdv` (solo permisos). Ningún otro código pone una comanda
  DISPONIBLE salvo `cerrarComandaEnTx`, que solo usa la transferencia después de mover la venta.
- Rechazo visible: el handler deja `console.warn('[cerrarComanda] rechazado: …')` con comanda, cantidad y
  usuario; el PdV muestra un aviso de 8 s.
- Salida para el cajero: la comanda sigue OCUPADO y su cuenta se cobra o se cancela desde ahí. Una huérfana
  previa se recupera abriendo la comanda de nuevo (probado en el test [6]).
- `debeCerrarComanda` con comanda sin venta local devuelve true: es una comanda abierta sin ítems; si igual
  tuviera una venta ABIERTA, el backend la frena (test [1]).
