# Plan — «Reintentar devolución» del pago online + cierre documental de la salida de dinelco

Rama: `feat/tienda-pago-produccion` (desde `origin/develop` 8494697c). Un solo PR a `develop`.

## Por qué

El 2026-12-14, en la prueba de humo con la clave de producción de dinelco, el cobro con tarjeta
salió bien pero la reversa por API dio **403 `Insufficient API Key permissions`** (a la clave le falta
`payment:reversal`, que dinelco habilita a pedido). Además la devolución automática estaba apagada
(`pagoDevolucionAutomatica=false`), así que el pedido quedó `REEMBOLSO_PENDIENTE` y **no hay forma
de reintentar la reversa por API después**: `intentarDevolucionAutomatica` solo se llama (a) al
cancelar/rechazar y (b) al detectar un pago tardío, y además sale con `null` si el interruptor está
apagado. La única salida es resolver a mano («ya devuelto», «no entró», «no se devuelve»).

Cuando dinelco habilite el permiso habrá pedidos pendientes que conviene devolver por API sin
cancelarlos de nuevo.

## Alcance

1. **Servicio** (`electron/services/pagos-online/pagos-online.service.ts`):
   `intentarDevolucionAutomatica(ds, pedidoId, opts?: { forzar?: boolean })`. Con `forzar`, se
   saltea **solo** el chequeo `cfg.pagoDevolucionAutomatica` (el interruptor gobierna lo automático,
   no lo que el personal pide a mano). Todo lo demás igual: estado `REEMBOLSO_PENDIENTE`, `pagoSesionId`,
   proveedor con `devolver`, claim `REEMBOLSO_PENDIENTE → DEVOLVIENDO` condicionado, evento
   `DEVOLUCION_AUTO` (OK / FALLO / INCIERTO), vuelta a `REEMBOLSO_PENDIENTE` si falla.
   El evento de un reintento manual debe distinguirse (campo `detalle` con prefijo «manual»,
   sin tocar el esquema).
2. **Handler** `reintentar-devolucion-pedido-online` (`pedidos-online-admin.handler.ts`):
   `ensurePermission(PERM_GESTIONAR)` como primera sentencia del `try`. Devuelve
   `{ success, devuelto, detalle }`; `no_hay_devolucion_pendiente` si el pedido no está en
   `REEMBOLSO_PENDIENTE` o el proveedor no devuelve por API; en fallo, `success:true, devuelto:false`
   con el motivo del proveedor (es un resultado esperable, no un error del servidor).
3. **Capas**: `preload.ts` (`reintentarDevolucionPedidoOnline`), `repository.service.ts` (abstracto),
   `repository-ipc.service.ts`, `repository-http.service.ts`, regenerar los dos
   `api-channel-map.generated.ts` con el script del repo.
4. **UI** (`list-pedidos-online`): botón «Reintentar devolución» junto a «Resolver devolución»,
   solo si `p.estadoPago === 'REEMBOLSO_PENDIENTE' && p.devuelvePorApi`. `devuelvePorApi` se calcula
   en `mapPedidoAdmin` (proveedor con `devolver`). Sin función ni getter en el template. Pide
   confirmación con `ConfirmationDialogComponent` (mueve plata del cliente). Muestra el resultado en
   un snackbar con el detalle del proveedor si falla.
5. **Docs**: `docs/runbooks/RUNBOOK-TIENDA-PAGO-DINELCO-PRODUCCION.md` (nuevo: permisos de la clave,
   mínimo ₲ 100, QR/Pix no disponibles en producción, aviso obligatorio para reversas y catastro,
   gotcha Cloudflare 1010 con Python, prueba de humo con sus resultados, preguntas a dinelco);
   actualizar `domains/pedidos-online.md` (skill), `workflows/todos-pendientes.md`, y el plan
   `PLAN-tienda-pagos-dinelco.md` con una nota fechada de la salida (sin reescribir lo anterior).
6. **Limpieza de producción**: marcar PO-000002 como devuelto cuando Gabriel devuelva a mano en el
   portal; la cuenta web 2 (teléfono de 9 dígitos) queda a decisión de Gabriel.

Fuera de alcance: cambiar el default de `pagoDevolucionAutomatica`; ocultar QR/Pix en el iframe
(depende de dinelco); migraciones (no hay cambios de esquema).

## Tests (`npm run test:pagos-dinelco`, ampliado)

- Interruptor apagado + cancelar → queda `REEMBOLSO_PENDIENTE` (sin llamada a `/payment/reversal`).
- Reintento manual con reversa `OK` → `DEVUELTO`, evento `DEVUELTO` y el del intento marcado manual.
- Reintento con 403 (nuevo modo del simulador `PERMISO`) → sigue `REEMBOLSO_PENDIENTE`, devuelve el
  motivo, **no** queda en `DEVOLVIENDO`.
- Reintento sobre pedido no pendiente (PAGADO / DEVUELTO / sin sesión) → no llama al proveedor.
- Dos reintentos concurrentes → una sola llamada a `/payment/reversal` (el claim condicionado).
- Sin `forzar` y con el interruptor apagado el comportamiento previo se conserva (regresión).
- Revertir el fix (quitar `forzar`) hace fallar el test del reintento: verificado a mano.
- La concurrencia real se prueba en Postgres (`TIENDA_PG=…`), no solo SQLite.

## Permisos

`PEDIDOS_ONLINE_GESTIONAR` (el mismo de «Resolver devolución»). La devolución por API mueve plata,
pero es la decisión por defecto (`DEVOLVER`) que ya toma ese permiso al cancelar.

## Riesgos

- Doble devolución si el proveedor tardó y no sabemos (INCIERTO): el reintento manual debe mostrar
  el aviso existente («verificá allá antes de devolver a mano») y no reintentar solo.
- Que el botón aparezca en pedidos de proveedores sin API (Bancard sí devuelve; IC Pay no).

## Auditoría del plan (2 agentes, ejes distintos, sin ver el trabajo del otro) — 2026-12-14

Coincidieron en un hallazgo ALTO y varios MEDIOS. Ninguno contradice al otro; todos se incorporan:

1. **ALTO — doble devolución tras un INCIERTO/TRABADA.** `intentarDevolucionAutomatica` devuelve el pedido a
   `REEMBOLSO_PENDIENTE` también tras un timeout (evento `INCIERTO`) o un barrido (`TRABADA`): el estado es idéntico
   al de un fallo limpio, así que el botón invita a una segunda reversa. **Diseño:** el servicio mira el último evento
   de devolución del pedido; si es `INCIERTO` o `TRABADA` devuelve `INCIERTA_PREVIA` y **no llama al proveedor** salvo
   que el handler reciba `confirmarIncierto: true`. La UI pide primero la confirmación normal y, ante
   `devolucion_incierta`, una segunda con advertencia explícita («verificá en el portal de dinelco si ya se anuló»).
2. **MEDIO — los `null` del servicio mezclan cuatro causas.** El reintento manual usa una función propia con
   resultado discriminado: `DEVUELTO | FALLO | EN_CURSO | NO_CORRESPONDE | INCIERTA_PREVIA`. `intentarDevolucionAutomatica`
   conserva su contrato (comparte el núcleo, no se reescribe su comportamiento).
3. **MEDIO — marcar «manual».** Los intentos manuales registran el tipo de evento `DEVOLUCION_MANUAL` (nadie lee
   `DEVOLUCION_AUTO` fuera del servicio: verificado con grep) y el cierre `DEVUELTO` lleva el estado `manual`.
   La detección de INCIERTO mira ambos tipos.
4. **MEDIO — el simulador no tiene modo `PERMISO`.** Se agrega (403) y el caso `RED` (INCIERTO) seguido de reintento.
5. **BAJO — caso Bancard** (`devuelvePorApi` verdadero): un test de reintento con el proveedor de Bancard.
6. **BAJO — scripts de mapas:** `npm run generate:web-api` y `generate:mobile-api` (el mismo script); verificar que ambos
   mapas incluyan el canal nuevo.
7. **Limpieza de producción (punto 6 del alcance)**: no va dentro del PR; son tareas operativas de Gabriel.
8. El runbook y el plan **no llevan ninguna clave ni token**: revisar el diff antes de commitear.

Tests agregados por esta auditoría: reintento tras INCIERTO (bloquea sin confirmación; con confirmación llama una
vez), tras TRABADA, estado `DEVOLVIENDO` → `EN_CURSO`, Bancard, y que un reintento manual exitoso deje el evento
`DEVOLUCION_MANUAL` + `DEVUELTO`/`manual`.
