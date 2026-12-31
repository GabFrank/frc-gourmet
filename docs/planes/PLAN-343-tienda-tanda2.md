# PLAN #343 — Tienda online: hallazgos medios y bajos (tanda 2)

Tanda 1 en PR #401. Esta tanda: puntos sin uPay ni decisiones de negocio.

## 1. Líneas del pedido vs total
- Problema: el total se calculaba desde las líneas, pero nada lo verificaba antes de guardar.
- Cambio: `electron/utils/pedido-online-totales.utils.ts` (`verificarTotalesPedido`): cada línea
  cuadra (precio × cantidad = subtotal, sin NaN ni negativos), la suma de líneas = subtotal y
  subtotal + envío = total (tolerancia 0,005). `crear-pedido-online` rechaza con
  `total_no_cuadra` y lo loguea.

## 2. Reintento del tótem con la clave de un pedido cancelado
- Problema: devolvía `success: true, repetido: true` aunque el pedido estuviera CANCELADO/RECHAZADO.
- Cambio: `respuestaReintentoTotem` en `totem.handler.ts`, igual que el reintento de la tienda
  de #401: `{ success: false, error: 'pedido_cancelado' }`.

## 3. M-auth8 (idempotencia de mesa atada al token)
- Revisado: ya está resuelto desde #370. `buscarPorIdemKey` busca por `mesaId` + clave (no por
  token) y el índice único es `UQ_pedidos_online_mesa_idem (mesa_id, idempotency_key)`; rotar el
  QR cambia solo `qr_token`, la mesa sigue siendo la misma. Sin cambios.

## 4. M-auth6 (índice LOWER(email) y registro sin enumeración) — queda afuera
- El registro devuelve la sesión al crear la cuenta: un mensaje genérico exige verificar el email
  antes de dar sesión (cambio de flujo y de front). El índice necesita migración PG + SQLite con
  chequeo de duplicados. No entró en el tiempo de esta tanda.

## Pruebas
- `npm run test:tienda-tanda2-343` (nueva), `test:tienda-hallazgos-343`, `test:pedidos-online`,
  `test:totem`, `tsc -p tsconfig.electron.json`.

## Riesgos
- Bajo: la verificación usa los mismos números que se calculan; solo frena un descuadre real.
- El tótem ahora recibe un error en un reintento de pedido cerrado: su pantalla de error genérica
  lo muestra y el próximo intento va con clave nueva.

## Auditoría del diff (26/12, 2 agentes): APROBADO CON OBSERVACIONES
- Precisión: el control de totales corre antes de persistir pero no dentro de una transacción (no hay una explícita en ese handler); compara lo que el mismo handler calculó, así que hoy frena NaN, negativos o cantidad < 1 y protege ante cambios futuros. No detecta un error de cálculo del propio handler.
- Aplicado: clave `error.pedido_cancelado` en es/pt/en del tótem (antes en pt/en caía al mensaje genérico).
- Queda (bajo, preexistente): en la carrera concurrente del tótem el catch no pasa por `respuestaReintentoTotem` (no duplica; error genérico). Tests del handler completo, pendientes.
