# PLAN — Crédito libre al APROBAR + aprobación automática del día 1 (Gourmet, alineado a Comercial #790/#791/#888)

Decisión de Gabriel (16-17/12/2026), ya en develop de Comercial (#790, #791; desktop #888):
- El crédito del funcionario vuelve **al aprobar** la liquidación (no al generar el borrador, no al pagar).
- El día 1 a las 00:01 el sistema genera las liquidaciones que faltan, rearma los borradores y **aprueba todas**; las de neto negativo quedan en borrador. Las aprobadas por el sistema necesitan la marca **«Revisado»** de RRHH para pagarse; las aprobadas a mano se pagan como hoy. Interruptor propio, **apagado por defecto**.

Reemplaza a `PLAN-credito-libre-al-generar-borrador.md` (#393), que liberaba con el borrador.

## Parte A — PR #393 (sobre develop): crédito libre al aprobar
1. Rebase de la rama `feat-credito-libre-borrador` sobre develop actual (hoy tiene conflictos).
2. `credito-tienda.utils.ts › comprometidoEnLiquidacion`: cuenta solo ítems `CPC_CUOTA` de liquidaciones **APROBADA** (saca BORRADOR). PAGADA no hace falta: al pagar la cuota queda cobrada y baja `saldoActual`.
3. `volver-borrador-liquidacion-sueldo`: el crédito vuelve a ocuparse solo (la consulta deja de contarla); igual que en anular, avisa si el cliente queda por encima del límite (`clientesExcedidos`).
4. Diálogo de cobro a crédito: la fila pasa a decir «Liquidación aprobada (se descuenta del sueldo)».
5. Se mantiene el fix de anular (cuotas con `liquidacion_id = NULL`).
6. Título y cuerpo del PR: «se libera al aprobar».

## Parte B — mismo PR #393: aprobación automática del día 1 + «Revisado»
1. Migración (sqlite y Postgres, como las demás): `liquidacion_sueldo.aprobada_automatica boolean default false`, `revisado boolean default false`, `revisado_por_id int null`, `fecha_revisado timestamp null`. Filas existentes quedan en false → se pagan como hoy.
2. `generarBorradorLiquidacion(ds, payload, getUser, {verificarPermiso})` se extrae del handler en develop (hoy solo existe en la pila de la red) para poder llamarlo sin usuario.
3. `electron/services/liquidacion-auto-aprobacion.ts`: corre cada hora desde el main; si el interruptor `rrhh.liquidacion.auto.aprobar.enabled` (config, false por defecto) está prendido y es día ≥1 del mes después de las 00:01 en Asunción y el período (mes anterior, igual que Comercial) no se corrió OK:
   - por cada funcionario activo con sueldo: sin liquidación del período → genera borrador; con BORRADOR → lo rearma (recalcula consumos); APROBADA/PAGADA/ANULADA → no toca;
   - aprueba si `totalNeto >= 0` y no hay disciplina pendiente (mismo control que el aprobar manual), con `aprobada_automatica = true`, `aprobadoPor = null`;
   - errores por funcionario se registran y no frenan a los demás; idempotente.
   - Disparo manual: handler `ejecutar-aprobacion-automatica-liquidaciones` (perm `RRHH_LIQUIDACION_APROBAR`, ADMIN) con período, para probar en alpha.
4. Handlers `marcar-revisado-liquidacion` / `quitar-revisado-liquidacion` (perm `RRHH_LIQUIDACION_APROBAR`).
5. Pago bloqueado sin marca: `pagar-liquidacion-sueldo` y el adaptador del pago consolidado (`pago-consolidado-adapters.ts`) rechazan `aprobada_automatica && !revisado` con «REVISÁ LA LIQUIDACIÓN ANTES DE PAGARLA». `volver-borrador` limpia `aprobada_automatica` y `revisado`.
6. UI (detalle de liquidación): botón «Revisado» / «Quitar revisado», chip «Aprobada por el sistema», botón «Pagar» deshabilitado sin marca; en el pago consolidado la fila aparece bloqueada.
7. Configuración: interruptor visible en Configuración RRHH (apagado).

## Parte C — PR nuevo sobre #392 (red de convenios, pila sin mergear)
Contrato con Comercial #790: mismos mensajes (`DESCUENTO_APLICADO` / `DESCUENTO_REVERTIDO`), cambia el momento.
1. `red_venta_descuento.avisado boolean default false` (migración de la red). `aplicar()` con liquidación deja el descuento **sin avisar**; los descuentos sin liquidación (manual / no descontar) se avisan como hoy.
2. `avisarAprobacion(m, liqId)`: encola `DESCUENTO_APLICADO` de los vigentes no avisados y los marca. Se llama al aprobar (manual o automático) y al pagar (sin repetir; cubre las aprobadas antes del cambio).
3. `retirarAviso(m, liqId, 'VUELTA_A_BORRADOR')` en volver a borrador: los avisados pasan a no vigentes con `DESCUENTO_REVERTIDO` y se recrean iguales con uuid nuevo y sin avisar (si se re-aprueba, la vendedora recibe un aviso nuevo y no lo descarta por idempotencia).
4. `revertir()` (rearmar/anular) manda `DESCUENTO_REVERTIDO` solo de los avisados; los no avisados se desactivan en silencio.
5. `borradoresAutomaticos` de la red: si el interruptor de aprobación automática está prendido, no corre (la corrida general ya cubre a todos). La espera a cierres confirmados se mantiene para la corrida general cuando la red tiene pares activos.
6. Docs de la red (`contrato-red.md`, manual) y la página `gourmet-api-red-convenios` + guía de la API: nuevos métodos y momento del aviso.

## Ajustes de la auditoría del plan (17/12)
- **Concurrencia:** tabla `liquidacion_auto_corrida` con `periodo` UNIQUE. La corrida toma el período insertando la fila (estado EN_CURSO → OK/ERROR) dentro de una transacción; si otra instancia ya la tiene, no corre. Un borrador por funcionario y período se sigue validando al generar.
- **Ventana:** la corrida automática solo actúa los días 1 a 5 del mes. Fuera de eso, solo el disparo manual. Prender el interruptor a mitad de mes no aprueba nada.
- **Migración de la red (C):** `avisado = true` para los descuentos existentes (ya se avisaron con la lógica vieja).
- **Caminos de pago:** se enumeran con grep todos los que pasan una liquidación a PAGADA (directo, consolidado, API gourmet-ops, lote) y el bloqueo va en una función común `assertPagable(liq)`, con prueba para cada camino.
- **Separación de funciones:** «Revisado» usa `RRHH_LIQUIDACION_APROBAR` (igual que Comercial); queda anotado como limitación.
- **Vuelta atrás:** antes del revert, apagar el interruptor y listar las liquidaciones `aprobada_automatica` sin pagar y sin «Revisado» para que RRHH las revise a mano.

## Pruebas
- Unitarias/e2e existentes: `liquidacion-descuento-cpc` (ajustar el escenario [K]: borrador NO libera; aprobada libera; volver a borrador re-ocupa; anulada re-ocupa), `tienda-credito`, `tienda-credito-pg`.
- Nuevo `test-liquidacion-auto-aprobacion`: interruptor apagado no hace nada; genera faltantes, rearma borradores, aprueba, neto negativo queda borrador, idempotente; pago sin «Revisado» rechazado (directo y consolidado); con marca se paga; aprobada a mano se paga sin marca; volver a borrador limpia marcas.
- Red: tests de dos sistemas de la G4 v2 + nuevos: aprobar avisa, volver a borrador retira, re-aprobar avisa con uuid nuevo, pagar no repite, anular revierte solo avisados.
- build, check, test:all en paralelo (línea base de develop: 6 fallas; no sumar).
- Prueba real con la copia de Don Franco (toca cobro a crédito en el PdV): generar borrador → cobrar a crédito (no libera) → aprobar (libera) → volver a borrador (re-ocupa) → disparo manual del día 1 → pagar bloqueado sin «Revisado» → marcar → pagar. Capturas al propietario. Facturar una venta en esa misma prueba.

## Riesgos
- Entre aprobar y pagar el funcionario usa crédito de un descuento aún no cobrado (aceptado por Gabriel; se recupera en la siguiente liquidación o finiquito).
- Corrida automática sobre todo el plantel: arranca apagada; se prende solo con el desktop nuevo instalado y tras el disparo manual en alpha.
- Mezcla con la pila de la red: el PR #393 va primero a develop; la pila #384→#392 + C se rebasa después.

## Vuelta atrás
- Parte A/B: revert del squash; columnas nuevas quedan sin uso (no se borran). Con el interruptor apagado no hay corridas.
- Parte C: sin merge todavía; la red sigue apagada.

## Datos en producción
- Sin arreglos retroactivos. Las 22 cuotas de David Alves (liq #40 anulada) siguen a decisión de Gabriel.
- Al promover: antes, listar los clientes de Don Franco que quedarían pasados del límite por borradores existentes (hoy esos borradores liberan nada en producción: el #393 no está mergeado).
