# PLAN #343 — Tienda online: hallazgos medios y bajos de la auditoría F1–F4 (tanda 1)

Issue: GabFrank/frc-gourmet#343. Decisión del propietario 13/12/2026: «cola nocturna».
Contexto: la tienda y el tótem están apagados en Don Franco; nada de esto toca cobro de caja, factura ni PdV.

## Alcance de esta tanda (solo código, sin datos de producción)

| # | Hallazgo | Cambio |
|---|---|---|
| A | `bodyLimit` 50 MB en /pub | Límite por ruta: `/pub/rpc` 1 MB, `/pub/pagos/:proveedor/aviso` 256 KB. El global sigue en 50 MB (uploads del staff y `qr-upload-routes`, que tiene su propio control). |
| B | keyGenerator del rate limit con `jwt.decode` | `jwt.verify` con el mismo secreto del plugin (leído antes de registrar el rate limit). Token con otra firma o `alg=none` → bucket por IP; un token vencido pero firmado por el servidor sigue en su bucket (`ignoreExpiration`, observación 1 de la auditoría). Así un token inventado no abre buckets nuevos. |
| C | `productoId` sin validar tipo | En `crear-pedido-online`, antes de consultar: `productoId` entero > 0 y `cantidad` (si viene) número finito ≥ 1 → `producto_invalido` / `cantidad_invalida`. |
| D | Monedas mezcladas | Si una opción trae otra moneda que la del primer ítem → `monedas_mezcladas`. |
| E | lat/lng NaN | `Number.isFinite` y rangos (lat −90..90, lng −180..180) en `crear-pedido-online` y `cotizar-envio-online`. NaN/Infinity → `falta_ubicacion_mapa` (crear) / `coordenadas_invalidas` (cotizar, el código que ya existía). |
| F | Reintento idempotente de un pedido CANCELADO/RECHAZADO devuelve success | `respuestaExistenteInvitado`: si el previo está CANCELADO o RECHAZADO → `{ success:false, error:'pedido_cancelado', numero }`. La tienda ya descarta la clave al recibir respuesta, así el siguiente intento va con clave nueva. Mensaje en `errores.ts`. |
| G | fetch a uPay sin `redirect:'error'` | `redirect: 'error'` en la llamada de `upay-checkout.provider` (no reenvía la X-Api-Key a otro host). |
| H | `checkoutUrl` no validada en servidor | En `respuestaInicio` (modo REDIRECCION): https y host del proveedor (igual que `esUrlPagoPermitida` de la tienda). Si no → `pago_url_invalida`. Solo REDIRECCION (los otros modos no navegan a `checkoutUrl`). |
| I | Doble clic en «Aceptar» de la bandeja | `aceptandoId`: el botón se deshabilita mientras la llamada está en curso (el servidor ya lo frena). |
| J | `down` de la migración de seguimiento | PG: `DROP COLUMN IF EXISTS`; SQLite: solo si la columna existe (PRAGMA). El `up` no cambia. |
| K | Mapas de topes sin poda | `Ventana.podar()` + `podarTopes(ahora)` exportada; un `setInterval(...).unref()` cada 10 min. También poda `fallosCuentaIp` vencidos. |
| L | Enumeración por tiempo en login | Si la cuenta no existe/inactiva/sin contraseña, se verifica igual contra un hash ficticio (calculado una vez) antes de responder. |

## Fuera de esta tanda (siguen abiertos en la issue)
- M-pay2 (necesita las respuestas reales de uPay STG), M-auth6 (índice único LOWER(email): hay que revisar duplicados en producción antes de la migración; y la enumeración por `email_en_uso` es una decisión de UX), M-auth8, M-F2-4, M-F2-6, M-F2-9, M-F2-10 (cambios de flujo de la tienda que conviene ver con el propietario), «líneas del pedido vs total».

## Pruebas
- Script nuevo `scripts/test-tienda-hallazgos-343.ts` (`npm run test:tienda-hallazgos-343`): C, D, E, F sobre `crear-pedido-online`/`cotizar-envio-online` con SQLite en memoria (mismo arnés que `test-pedidos-online-e2e`), H con `respuestaInicio` (o `iniciarPagoPedido` con proveedor simulado), K y L unitarios sobre `tienda-limites` / handler de login, G con fetch simulado que verifica `redirect:'error'`, A y B con `fastify.inject` si el arnés lo permite (si no, prueba unitaria del keyGenerator extraído).
- Regresión: `test:pedidos-online`, `test:pagos-online`, `test:pedidos-online-pago`, `test:tienda-online-migracion`, `test:pedidos-online-detalle`.
- build (tsc electron + ng build), check, test:all con 3 suites en paralelo: sin fallas nuevas sobre la línea base.
- UI (I): captura de la bandeja con el botón deshabilitado en modo oscuro, si el sandbox levanta a tiempo; si no, se declara.
- No toca cobro/factura/PdV: no aplica la prueba de cobrar y facturar.

## Riesgo
Bajo. Todo es validación de entrada o endurecimiento en la superficie pública, que está apagada en producción. El cambio de B afecta al rate limit del staff: con token válido el bucket es el mismo que hoy.

## Auditoría del plan (14/12/2026)
APROBADO CON OBSERVACIONES: (1) B con `ignoreExpiration` — corregido arriba; (2) D: verificado en producción que los productos de la carta online tienen precio solo en guaraníes; (3) H: un proveedor REDIRECCION sin hosts se rechaza (solo uPay es REDIRECCION y tiene hosts); (4) E solo alcanza al camino IPC (JSON no trae NaN), inofensivo; (5) G: `FetchLike` acepta `init: any`; uPay STG no se pudo probar (sin claves), el pago con tarjeta sigue apagado.

## Auditoría del diff (14/12/2026)
APROBADO CON OBSERVACIONES (bajas): (1) con la poda, los fallos de login de una cuenta desde una IP que no llegaron al bloqueo se olvidan 15–25 min después del último (antes, hasta un login correcto); quedan los topes por hora (20 por IP, 30 por cuenta). Aceptado. (2) cantidad ≥ 1 como dice el plan — corregido. (3) el tótem tiene su propia idempotencia y un reintento de un pedido cancelado sigue devolviendo `repetido`; cambiarlo pide tocar la pantalla del tótem: queda anotado en #343. (4) `reiniciarLimitesTienda` ya limpia las acciones (falso positivo).
