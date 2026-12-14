# Runbook — pago con dinelco en producción (tienda online)

Plan de origen: `docs/planes/PLAN-tienda-pagos-dinelco.md`. Código:
`electron/services/pagos-online/proveedores/dinelco.proveedor.ts`.
Estado al **2026-12-14**: clave de producción cargada, cobro con tarjeta probado en vivo, **reversa por API
pendiente del permiso `payment:reversal`**, pago online apagado para los clientes.

## Qué hay que tener antes de prender dinelco para clientes

| Requisito | Quién | Estado 2026-12-14 |
|---|---|---|
| Clave `di_sk_…` de producción cargada en una cuenta de pago online (Config Tienda Online → Cuentas) con entorno PRODUCCIÓN | Local | Hecho: cuenta id 1 «TARJETA - DINELCO», inactiva |
| `https://app.frc-gourmet.com` registrado como dominio del iframe en esa clave | dinelco (canal digital) | Hecho: el iframe cargó en la prueba |
| Permiso `payment:reversal` en la clave | dinelco (canal digital) | **Pendiente**: la reversa dio `403 Insufficient API Key permissions` |
| Permiso `payment:create` (solo para «guardar tarjeta») | dinelco | La consulta `GET /v3/payment/{ref}` dio 404, no 403: probablemente está; confirmar |
| URL de callback del comercio `https://app.frc-gourmet.com/pub/pagos/dinelco-<N>/aviso` | dinelco la configura | **Pendiente**: `N` = id de la cuenta (hoy 1) |

La URL de aviso **no es necesaria para cobrar** (el job consulta cada 60 s), pero según dinelco es por donde llega
el resultado de las **reversas** y el **token del catastro de tarjeta guardada** (que no tiene endpoint de consulta).
Sin ella, «Permitir guardar tarjetas» debe quedar en **NO**.

## Cómo se carga la clave (sin pasarla por el chat)

1. La clave nunca se escribe en un chat ni en un archivo del repo. Se pega en una página local de un solo uso que la
   guarda en el llavero (`security add-generic-password`, ítem `frc-dinelco-produccion-apikey`).
2. Se valida contra el host de producción sin crear cobros:
   `GET https://checkout.dinelco.com.py/dinelco-checkout/api/v1/checkout-session?clientReferenceId=FRCG-0-xxxx` → **404 = la clave sirve**
   (401/403 = no). Y `GET …/api/v3/payment/FRCG-0-xxxx` → 404 (403 = falta `payment:create`).
3. Se guarda en la cuenta con `guardar-forma-pago-online` (`valores.entorno=PRODUCCION`, `secretos.apiKey`). La clave queda como
   secreto **de esa cuenta** (no en `pagoConfigJson`). `probar-forma-pago-online` / `probar-tienda-pago` confirman.

## Prueba de humo (resultado del 2026-12-14)

Con la tienda abierta unos minutos, un producto de ₲ 1.000 y la cuenta activa:

- Pago con **tarjeta**: aprobado (operación `634886867922`), el pedido pasó a PAGADO y «Pago confirmado» en la tienda.
- Opción **QR** del iframe: «No pudimos generar el código QR». **No es un fallo del comercio**: dinelco confirmó que QR y Pix
  están solo en pruebas y todavía no en producción. El formulario embebido igual muestra la opción.
- Rechazo del pedido con decisión «devolver»: quedó `REEMBOLSO_PENDIENTE` (la devolución automática estaba apagada).
- Reversa por API (`POST /payment/reversal`): **403**. Falta el permiso en la clave.
- Se cerró la tienda. La devolución de esos ₲ 1.000 quedó para hacerla a mano desde el portal de dinelco (al 2026-12-14 todavía no hecha).

## Reglas de dinelco (respuesta del 2026-12-14)

- Monto mínimo por transacción: **₲ 100**.
- Reversa: dentro de 24 h por API (marcas Visa/Mastercard/Dinelco «deberían» funcionar); pasadas las 24 h, **manual contactando a dinelco**.
- QR (SIP) y Pix: devolución **manual**; sin app de pruebas para QR débito; Pix no se puede probar todavía.
- Catastro de tarjeta: sin endpoint de consulta ni de baja de token.
- Portal de comercio con liquidaciones: solo en producción.
- Contacto técnico: Derlis Cabrera, +595 971 930904, lunes a viernes de 8 a 17.

## Operación

- **Devolver un pago con tarjeta**: al rechazar/cancelar un pedido pagado con «devolver», si la devolución automática está prendida y la
  clave tiene `payment:reversal`, se anula sola. Si no, queda en la cola `REEMBOLSO_PENDIENTE`: botón **Reintentar devolución**
  (cuando el permiso esté) o **Resolver devolución** (si ya se devolvió en el portal de dinelco, el pago no entró, o no se devuelve).
- Nunca devolver a mano un pago marcado «INCIERTO»: primero verificar en el portal de dinelco si se anuló.
- **Cloudflare bloquea el user-agent de Python** (`urllib`) en `app.frc-gourmet.com` con el error `1010`. Para scripts contra producción usar `curl`.
- El token de acceso del agente (device grant) vence en minutos: hay que re-aprobar por QR en `/aprobar-dispositivo`.

## Preguntas abiertas a dinelco

1. ¿Se puede crear la sesión indicando que solo ofrezca tarjeta, para ocultar QR/Pix hasta que los habiliten?
2. Habilitar `payment:reversal` (y confirmar `payment:create`) en la clave de producción.
3. Configurar el callback `…/pub/pagos/dinelco-1/aviso`.
4. Cuotas: cómo vienen informadas en la consulta de la sesión.
