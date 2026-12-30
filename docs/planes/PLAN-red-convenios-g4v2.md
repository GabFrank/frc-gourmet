# PLAN G4 v2 — Red de convenios venta por venta en FRC Gourmet (#381)

Reemplaza la G4 por lote (#389). Contrato: página Loom «red-convenios-contrato-venta» (v2, aceptado por Gourmet el 11/12) y el código de referencia de Comercial (PR #765, `VentaRedHash`, `VentaRedService`, `VentaRedDescuentos`, `CierrePeriodoService`, `VentaRedScheduler`), que es la fuente de verdad de los formatos.

## Problema
Gabriel rediseñó el 10/12 el cierre mensual: cada venta a crédito de un funcionario con convenio viaja al momento a su empleadora, la empleadora la ve, la reclama o la descuenta en la liquidación (una línea por empresa + anexo), y el día 1 la vendedora cierra el período con una sola deuda CONVENIO. Comercial ya lo implementó. Gourmet tiene el lote (obsoleto) y Don Franco no puede sumarse a la red sin esto.

## Alcance
Gourmet cumple los dos roles: **vendedora** (funcionarios de Bodega/Farmacia comen en Don Franco) y **empleadora** (funcionarios de Don Franco compran en Bodega/Farmacia).

1. **Entidades + migración `1796000000000-RedConveniosVenta`** (SQLite y Postgres, con `down`):
   - `convenio_venta_red` (uuid único, rol VENDEDORA/EMPLEADORA, empresa_par_id, venta_id local/venta_id_origen remoto, cpc_id, funcionario_id/cliente_id, id_remoto_funcionario, tipo_doc, documento, nombre, comprobante, sucursal_id, fecha (texto ISO -03:00), periodo, fuera_termino, moneda_iso, monto, monto_original, estado (VIGENTE, PENDIENTE_VINCULO, EN_RECLAMO, NO_DESCONTAR, ANULADA), estado_previo, version, version_empleadora, visto_del_par, motivo/nota reclamo, huella, cierre_uuid, enviada_at).
   - `convenio_venta_descuento` (descuento_uuid, venta_uuid, liquidacion_id, periodo, monto_descontado, remanente, vigente) — descuentos de la empleadora y su espejo en la vendedora (crédito repuesto).
   - `convenio_cierre` (cierre_uuid, version, rol, par, periodo, total, saldo_anterior, cierre_anterior_uuid, estado BORRADOR/ENVIADO/CONFIRMADO/DESCUADRE, huella, detalle, absorbido_por, deuda_uuid) y `convenio_cierre_ajuste` (ajuste_uuid, venta_uuid, monto, cierre_uuid destino).
   - `convenio_limite_red` (par, funcionario, limite, vigente_desde) para LIMITE_ASIGNADO.
   - Se sacan las tablas, entidades, servicio, IPC y rutas del lote (`red_lote*`, `red-lote.service.ts`, `LOTE_*`, `convenioLoteEstado`); la migración nueva hace `DROP TABLE IF EXISTS` de las del lote (solo existían en bases de prueba: #389 nunca se mergeó) y se borra `1795900000000-RedConveniosLote`.
2. **Huella** (`contrato-hash.ts`): `hashVentaRed` y `hashCierreRed` idénticos a `VentaRedHash.java` (texto con trim+NFC, nulos vacíos, fecha -03:00 a segundos, montos enteros, uuids en minúsculas, líneas ordenadas, línea `saldo|` solo con saldo ≠ 0). Prueba con los 4 vectores de Comercial (venta1, venta2, cierre1, cierre2) con las entradas completas de `VentaRedHashTest`.
3. **Vendedora — emitir** (`red-venta.service.ts`):
   - En `cobrar-venta-credito` (y en el alta de CPC de pedido web a cuenta, si el cliente es vinculado): si el cliente tiene `convenio_vinculo` VINCULADO, se aplica **«sin red no hay convenio»**: red encendida, par activa, PING o envío OK en los últimos 5 min y bandeja sin envíos trabados hacia ese par; si no, la venta a crédito se rechaza con un mensaje claro (se puede cobrar con otro medio). Además respeta el LIMITE_ASIGNADO de la empleadora si existe (el menor entre límite del cliente y el de la red).
   - En la **misma transacción** crea `convenio_venta_red` VIGENTE (v1) y encola VENTA_CONVENIO con huella. Período = mes de la venta en hora de Asunción; si ese período ya se cerró, entra al siguiente con `fueraTermino`.
   - Anular la venta (o su CPC) → VENTA_ANULADA; corregir monto → VENTA_CORREGIDA (nueva huella); rechazar reclamo → RECLAMO_RECHAZADO. Si la venta ya entró en un cierre CONFIRMADO, en vez de reabrir genera un ajuste para el cierre siguiente.
4. **Empleadora — recibir**: VENTA_CONVENIO crea la copia (VIGENTE, o PENDIENTE_VINCULO si el idRemoto/documento no corresponde a un funcionario con adhesión activa), verifica la huella (distinta = error permanente). Acciones de RRHH: reclamar, retirar reclamo, no descontar, vincular a mano; asignar límite (LIMITE_ASIGNADO; la suma de límites de todas las empresas no puede pasar lo descontable del funcionario).
5. **Versiones cruzadas** exactamente como el contrato: `version` de la vendedora, `version_empleadora`, `vistoDelPar`, descarte de versiones viejas, reclamo no visto sigue abierto, ANULADA es final.
6. **Liquidación (empleadora)**: el concepto `CONSUMO_CONVENIO` del lote se reemplaza por `CONVENIO_RED`: una línea por empresa «COMPRAS EN <empresa> - aaaa-mm» con las ventas VIGENTES hasta el período + remanentes, de la más vieja a la más nueva, sin pasar el neto disponible; anexo por venta (IPC `red-venta-anexo-liquidacion`). Al aprobar (no al guardar el borrador, como Comercial #790): DESCUENTO_APLICADO por venta; al volver a borrador, rearmar lo avisado o anular: DESCUENTO_REVERTIDO. Venta ya descontada que se anula o baja de monto: reintegro HABER `CONVENIO_RED_REINTEGRO` en la liquidación siguiente.
7. **Crédito (vendedora)**: DESCUENTO_APLICADO repone el crédito del cliente por el monto descontado (cobro de las cuotas de esa CPC **sin mover caja**, forma de pago de red, igual que los cobros sin caja de G4/G2c); DESCUENTO_REVERTIDO lo deshace. NO_DESCONTAR repone el crédito igual (la deuda sigue entre empresas).
8. **Cierre del período (00:01 del día 1, worker de la red)**: la vendedora arma CIERRE_PERIODO por par con VIGENTE, NO_DESCONTAR y PENDIENTE_VINCULO del período + ajustes + saldo anterior negativo no absorbido; la empleadora crea las ventas en tránsito, compara y responde CIERRE_CONFIRMADO o CIERRE_DESCUADRE (con detalle; EN_RECLAMO local y no en el cierre = descuadre). Con CONFIRMADO y total > 0, la vendedora propone **una** deuda CONVENIO por el mecanismo de G2a (uuid derivado de cierre+versión, `deudaUuid` como en Comercial). Total < 0: sin deuda, viaja como `saldoAnterior`; cancelación manual con deuda PRESTAMO «SALDO A FAVOR CIERRE CONVENIO aaaa-mm». Cambio antes de confirmar → reemite con version+1; respuesta a versión vieja se ignora. `red-deuda.service` acepta la deuda CONVENIO solo si viene de un cierre CONFIRMADO propio con ese monto (reemplaza `loteDeDeudaConvenio`).
9. **Borradores automáticos 00:01 del día 1**: la empleadora genera los borradores de liquidación de los funcionarios con ventas de la red, solo con el flag `rrhh.liquidacion.auto.enabled` (apagado por defecto) y si todos los cierres del período de sus pares están CONFIRMADOS; si falta alguno, reintenta cada hora y deja aviso en el log de la red. Aprobación y pago siguen siendo manuales.
10. **Arranque**: al encender un par, la vendedora manda las VENTA_CONVENIO de los vinculados desde `inicio_red` (botón «Sincronizar ventas» e IPC), idempotente por uuid.
11. **IPC + rutas RPC** (lectura para el Gerente/gourmet-ops): listar ventas de la red (rol, par, estado, período, funcionario), detalle, acciones RRHH/vendedora, cierres (listar, cerrar a mano, cancelar saldo), anexo. Permisos: RRHH para acciones de empleadora, ADMIN/CONVENIO_ADMIN para cierres y correcciones.
12. **Pantalla**: pestaña «Ventas» en Financiero > Red de convenios (lista con filtros, acciones según rol) y «Cierres». Capturas en modo oscuro.
13. **Docs**: `docs/convenios/contrato-red.md` (sección venta por venta, sin lote), manual de puesta en marcha y guía de pruebas, página `gourmet-api-red-convenios`.

## Fuera de alcance
POS/cobro en caja y factura no cambian (solo el gate de crédito a vinculados). Pantalla del cierre por lote: se elimina.

## Pruebas
- Unitarias de huella con los 4 vectores de Comercial (byte a byte).
- Reglas: período en el borde 23:59:59/00:00 -03:00, fuera de término, reparto con tope y prioridad por fecha entre pares, versiones cruzadas (reclamo cruzado con corrección → EN_RECLAMO con monto nuevo en los dos; reclamo cruzado con anulación → ANULADA en los dos).
- e2e con dos instalaciones Gourmet (SQLite y Postgres) por HTTP real: venta → VIGENTE en la empleadora; reclamo/retiro/rechazo; no descontar; liquidación con DESCUENTO_APLICADO y crédito repuesto en la vendedora; revertir; cierre → CONFIRMADO → deuda CONVENIO única; descuadre; saldo negativo arrastrado y cancelación manual; corte de red y reenvío sin duplicar.
- «Sin red no hay convenio»: rechazo de `cobrar-venta-credito` con red caída / bandeja trabada; venta a no vinculado sin cambios.
- **Cobro real** (toca cobro): en la vista previa o con la copia de Don Franco, abrir caja, hacer una venta a crédito a un vinculado y a un cliente común, cobrarlas, verificar que la caja no se mueve, que la CPC se crea igual que antes y que facturar/imprimir ticket sigue igual. Capturas al chat.
- Compatibilidad con Comercial: mensajes generados por Gourmet verificados contra el código Java de referencia (los vectores) y un script independiente que recalcula huellas.
- `build`, `check`, `test:all` (línea base: las mismas fallas que develop, ninguna nueva); el test de migraciones con up/down.

## Riesgos y mitigación
- **Bloquear ventas a crédito normales**: el gate solo aplica a clientes con vínculo VINCULADO y red encendida; con la red apagada (por defecto) no cambia nada. Prueba explícita de cliente común.
- **Doble descuento o doble deuda**: uuids deterministas, descarte por versión, una deuda por par/período validada contra el cierre CONFIRMADO.
- **Mover caja por error**: la reposición de crédito usa cobros sin caja ya probados en G2c/G4; e2e verifica saldos de caja.
- **Hora**: todo período en hora de Asunción con la función compartida.
- **Stack largo**: la rama sale de la de docs (#391) y su PR va arriba de toda la pila; se mergea al final, en orden.

## Vuelta atrás
- Red apagada por defecto y flag de borradores automáticos apagado: en producción no cambia nada hasta encender.
- `down` de la migración borra solo las tablas nuevas; se frena si hay cierres CONFIRMADOS o liquidaciones con ítems `CONVENIO_RED` (igual que Comercial).
- Revertir el PR (squash) deja la pila #384–#391 como estaba, sin el lote.

## Entrega
Rama `bot/ceo-frc-gourmet/feat-red-convenios-g4v2` desde la de docs (#391), PR borrador «feat(red-convenios): G4 v2 venta por venta», sin mergear; #389 queda reemplazado (se cierra al mergear la pila).

## Observaciones de la auditoría del plan (se aplican al implementar)
- **Apagado seguro:** procedimiento en el manual y prueba e2e de apagar la red a mitad de período: las ventas VIGENTES, reclamos y cierres en vuelo quedan como están, la bandeja conserva los envíos y al volver a encender se entregan sin duplicar; mientras está apagada, los vinculados se cobran con otro medio. El `down` de la migración solo sirve antes del primer cierre confirmado; después, la vuelta atrás es apagar la red.
- **Entrega diferida al cierre:** el CIERRE_PERIODO de un par no sale mientras haya VENTA_CONVENIO/cambios de ese par sin entregar en la bandeja (el worker reintenta cada ciclo); prueba e2e con una venta de las 23:59:59 retenida en la bandeja y entregada después de las 00:01.
- **Excepción operativa en caja:** con la red caída, el mensaje en caja dice qué hacer (cobrar con otro medio o anotar como consumo común con autorización del encargado según la regla actual del local); el manual de puesta en marcha incluye la comunicación a cajeros de Don Franco antes de encender.
- **Tablas del lote:** el DROP enumera explícitamente red_lote, red_lote_item y red_lote_evento; verificar que ninguna instancia real aplicó 1795900000000 (solo bases de prueba de la estación).
- **Datos personales:** viajan solo los campos del contrato; los logs de la red no guardan documento ni nombre, solo uuids y montos; las pantallas y RPC de ventas de la red exigen permiso RRHH/ADMIN/CONVENIO_ADMIN.
