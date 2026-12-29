# PLAN — Crédito por convenio sin conexión con la empresa par

Decisión de Gabriel (29/12/2026): con Bodega o Farmacia caídas, la caja **vende igual con aviso**.
El saldo y el límite de cada funcionario los controla Gourmet; la venta queda en la bandeja (`red_envios`)
y sale sola cuando el par vuelve.

## Qué cambia
- `gateCreditoRed` (electron/services/red/red-venta.service.ts) ya no lanza por falta de contacto en 5 min
  ni por envíos trabados: devuelve un aviso. Sigue lanzando por par INACTIVA y por pasarse del LIMITE_ASIGNADO.
- El límite se controla con el saldo local del cliente, que ya suma las ventas a crédito no entregadas al par:
  dos ventas offline que juntas pasan el límite → la segunda se rechaza.
- `cobrar-venta-credito` devuelve `avisoRed`; el diálogo de crédito lo muestra fijo (hasta tocar «Entendido»).
  Bandeja con ERROR: aviso distinto («Hay envíos con error… avisá al administrador»), fijo, y `console.warn`.
- Pedido web a cuenta: se carga igual; el aviso queda en el log.

## Idempotencia
VENTA_CONVENIO lleva el uuid de la venta; si el par recibió y la confirmación se perdió, el reintento responde
DUPLICADO y no crea otra venta (probado en test:red-convenios-venta, «reentrega: sin duplicar»).

## Si el par rechaza una venta ya entregada al cliente (p. ej. NO_ES_FUNCIONARIO, baja durante la caída)
1. El envío queda en ERROR en *Financiero > Red de convenios* y la caja muestra el aviso fijo en cada venta a ese par.
2. El administrador (o el CEO Gourmet por la base) revisa el motivo.
3. La deuda del cliente en Gourmet sigue viva (CPC activa): se cobra por otro medio o, si corresponde,
   se marca como incobrable con OK de Gabriel. El envío en ERROR se descarta después de resolverlo.
Exposición máxima: lo vendido a ese funcionario durante la caída, nunca más que su LIMITE_ASIGNADO.

## Caída cruzando fin de mes
Las ventas que llegan después del cierre del par entran al período siguiente como fuera de término (periodoAbierto).

## Vuelta atrás
Revertir el squash. Sin migración ni datos. Las ventas encoladas durante la caída no se pierden: se entregan al volver.

## Desviaciones respecto del plan auditado (29/12/2026)
- El plan auditado se registró como «PLAN-red-venta-sin-conexion» / rama fix-red-venta-sin-conexion; el archivo y la rama finales son
  PLAN-red-credito-sin-conexion.md y bot/ceo-frc-gourmet/red-credito-sin-conexion. Mismo contenido.
- Snackbar: el plan decía 8 s; queda fijo hasta «Entendido», por la observación de auditoría (aviso persistente).
- `gateCreditoRed` devuelve `string | null` en vez de `{ aviso }`.
- Pendiente: captura del aviso en la caja real (no se levantó la UI) y verificación en producción con la alpha.
