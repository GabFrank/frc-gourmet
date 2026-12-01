# Plan — POS integrado: el F20 autoriza en el paso 1 + registrar aprobado con el comprobante

Rama `feat/pos-integrado` (PR #376). Continúa `PLAN-pos-integrado` (ya implementado y borrado).

## Evidencia (laboratorio con el F20 real, 2026-12-01)

Dinelco F20, app 1.3.2893, comercio 100471 «Laboratorio Pruebas», tarjeta de prueba DINELCO CRÉDITO.
Cruce del reporte «Consultar transacción» del F20 con `pos_intentos_cobro_log`:

| F20 (aprobado) | Intento | Paso 1 | Paso 2 | Sistema |
|---|---|---|---|---|
| 15:26:34 | #10 | 202 `{bin,nsu}` a las 15:26:35 | 500 «RECHAZADA, VUELVA A INTENTAR» | SIN_RESPUESTA → declarado sin cobro (mal) |
| 15:52:45 | #13 | 202 a las 15:52:46 | 202 aprobación completa | APROBADO, línea creada |
| 15:55:34 | #14 | 202 a las 15:55:35 | 500 «RECHAZADA…» en 0,9 s | SIN_RESPUESTA |

- La venta queda **aprobada en el F20 en el mismo segundo en que responde el paso 1**, antes de que exista el paso 2. El paso 2 (`/pos/descuento`) entrega el resultado. Si falla, contesta 500 aunque haya cobrado.
- El comprobante de las 15:55 salió impreso con la boleta y la autorización de las 15:52. No hay que fiarse de la boleta como identificador único sin cotejar.
- Paso 1 con 500 «RECHAZADA…» a los ~30 s: tarjeta no pasada a tiempo o sin papel. **Ninguno figura en el reporte del F20** (#7, #11, #12): esos sí son rechazos.
- Paso 1 sin respuesta (timeout 75 s, #8): no había tarjeta. Pero si se hubiera pasado, pudo cobrar.

La suposición del código, «el paso 1 sólo lee la tarjeta y nunca cobra», es falsa para este aparato. Está en tres lugares:
1. `rest-dos-pasos.driver.ts` `iniciar`: un paso 1 sin respuesta o sin `bin/nsu` → `SIN_COBRO`.
2. `cobro-pos.service.ts` `recuperarAlArranque`: un intento en `ENVIADO_PASO1` o `ESPERANDO_PASO2` (dos pasos) → `SIN_COBRO`.
3. `cobro-pos.service.ts` `ESTADO_DE.REQUIERE_PASO2 → SIN_COBRO` (sólo si un driver devuelve REQUIERE_PASO2 donde no corresponde; queda).

## Cambio 1 — `paso1PuedeCobrar` (genérico, por dialecto)

- `DialectoRestDosPasos.paso1PuedeCobrar?: boolean`. Feitian/Dinelco = `true` (evidencia arriba). Bancard = sin cambio (no hay evidencia; su lab no aprobó nunca).
- `DriverPos.paso1PuedeCobrar?(op): boolean` (opcional, default false), expuesto por el driver REST para las operaciones `dosPasos`.
- En `iniciar` (dos pasos) con `paso1PuedeCobrar`:
  - `fase === 'enviado'` (sin respuesta o cortado) → `SIN_RESPUESTA` «El POS no devolvió el resultado: puede haber cobrado».
  - 2xx sin `bin/nsu` → `SIN_RESPUESTA`.
  - HTTP ≥ 400 con respuesta → **sigue siendo rechazo** (`RECHAZADO` / `OCUPADO`). Es la evidencia: el F20 sólo autoriza después de leer la tarjeta y en ese caso devuelve `bin/nsu`. El rechazo del paso 1 con 500 a los 30 s no figura en el reporte.
  - Sin `paso1PuedeCobrar`: comportamiento actual.
- `recuperarAlArranque`: si `driver.paso1PuedeCobrar(op)`, `ENVIADO_PASO1` y `ESPERANDO_PASO2` → `SIN_RESPUESTA` (conserva el lock), no `SIN_COBRO`.
- `consultarCobro` en Dinelco con un intento sin `bin/nsu` (paso 1 perdido): el dialecto ya devuelve `NO_ENCONTRADO` cuando no hay paso 2 para reenviar. Verificarlo con un test.
- Paso 2 con 500: ya es `SIN_RESPUESTA` (sin cambio; el test `sinRed` lo cubre).

## Cambio 2 — Registrar aprobado con el comprobante

Hoy un cobro `SIN_RESPUESTA` de Dinelco sólo se resuelve con «Consultar» (reenviar el paso 2, que el F20 no contestó) o «Declarar sin cobro». Falta la salida para «el POS cobró y tengo el ticket».

- Servicio `registrarConComprobante(ds, token, usuarioId, { codigoAutorizacion, numeroReferencia, ultimos4?, observacion })`:
  - Estados de origen: `SIN_RESPUESTA` y `DESCARTADO`. DESCARTADO corrige un «sin cobro» declarado por error, como el #10. Otros estados → `POS_ESTADO_INVALIDO`.
  - Validación:
    - autorización 4–12 caracteres alfanuméricos;
    - referencia 1–30 alfanuméricos;
    - `ultimos4` opcional, 4 dígitos;
    - observación de 5 caracteres o más.
    - Todo en mayúsculas.
  - **La referencia no puede estar ya en otro intento** de la misma máquina en `APROBADO`/`ANULADO`/`ANULACION_SOLICITADA` → `POS_REFERENCIA_USADA` con la venta del otro intento. Es el caso del comprobante de las 15:55 con la boleta de las 15:52.
  - Transición CAS a `APROBADO`:
    - `lockMaquinaPosId = null`, `finalizadoEn`, `montoAprobado = monto`, `medio = medioElegido ?? 'CREDITO'`;
    - `panEnmascarado = '****' + ultimos4` si vino;
    - `revisar = true`, `motivoRevision = 'APROBACIÓN CARGADA A MANO DESDE EL COMPROBANTE'`;
    - `resueltoPorId`, `resolucion = 'COMPROBANTE'`, `observacionResolucion`.
  - Queda **aprobado sin línea**. La UI de cobro lo registra en la venta con el flujo normal: el diálogo recibe APROBADO y `registrarLineaPos`. Desde Cobros con POS queda «SIN REGISTRAR» y se vincula como hoy.
  - Si el intento ya tiene `pagoDetalleId` → `POS_ESTADO_INVALIDO`.
- Handler `pos-cobro-registrar-comprobante`: `ensurePermission POS_RESOLVER_COBROS` primero; respuesta `{ok, intento}` / `{ok:false,codigo,mensaje}`. Plumbing: preload, `repository.service` + ipc + http, regenerar los dos `api-channel-map.generated.ts`.
- UI:
  - Componente compartido `registrar-comprobante-pos-dialog` (ts/html/scss) con autorización, boleta/referencia, últimos 4 (opcional) y motivo.
  - `cobro-pos-dialog`, fase sin-respuesta: botón «Registrar con el comprobante» → abre el diálogo → al volver, `aplicar(intento)` (APROBADO → cierra y crea la línea).
  - `list-cobros-pos`: acción de menú «Registrar con el comprobante» para `SIN_RESPUESTA` y `DESCARTADO`, con `*appHasPermission="'POS_RESOLVER_COBROS'"`.
- Sin migración: las columnas existen (`resolucion` es varchar). Verificar el largo.

## Tests (scripts/test-pos-drivers.ts, scripts/test-pos-integrado.ts)

- Drivers, Feitian:
  - paso 1 `colgar`/`cortar` → `SIN_RESPUESTA` (antes SIN_COBRO);
  - paso 1 `sinNada` (2xx sin bin/nsu) → `SIN_RESPUESTA`;
  - paso 1 `rechazar` (500) → `RECHAZADO`.
- Drivers, Bancard: paso 1 colgar → sigue `SIN_COBRO`.
- Integración, Feitian:
  - paso 1 colgado → SIN_RESPUESTA y el POS queda bloqueado;
  - recuperación de un `ESPERANDO_PASO2` viejo → SIN_RESPUESTA; en Bancard → SIN_COBRO.
- Integración, comprobante:
  - registrar con comprobante desde SIN_RESPUESTA → APROBADO sin línea, a revisar, lock liberado;
  - desde DESCARTADO → ídem;
  - referencia ya usada → `POS_REFERENCIA_USADA`;
  - estado inválido (APROBADO, RECHAZADO) → `POS_ESTADO_INVALIDO`;
  - sin permiso → FORBIDDEN;
  - después, `crearLineaDeIntento` lo registra en la venta.
- Mutación: revertir cada cambio y ver que algún test falle.

## Docs

- Manual de pruebas: casos del F20 real.
  - «RECHAZADA, VUELVA A INTENTAR» = mirar papel, datos móviles y tarjeta.
  - Ante «no confirmó», mirar Consultar transacción en el F20.
  - Registrar con el comprobante.
- Skill `domains/financiero-bancos-pos.md`: hallazgos del F20 (eco 400, 202, paso 1 autoriza, 500 tras aprobar, comprobante con boleta repetida, datos móviles requeridos).
- Backlog: preguntas a Bepsa:
  - por qué el paso 2 da 500 después de aprobar;
  - consultar por `facturaNro`;
  - si el paso 1 autoriza siempre;
  - qué devuelve un rechazo real del autorizador.

## Fuera de alcance

- Consulta de Dinelco por `facturaNro`: no existe en el manual 1.0.6. Va a Bepsa.
- Cambiar Bancard: sin evidencia.

## Ajustes tras la auditoría del plan (2 agentes: plata · genericidad/UX)

1. **Por operación, no por dialecto**: `RutaOperacionDialecto.paso1PuedeCobrar` (sólo `tarjeta(...)` en Feitian). Contrato: `DriverPos.paso1PuedeCobrar?(op)`, que también usará un driver no REST.
2. **Paso 1 con `paso1PuedeCobrar`**: sin respuesta, cortado, **≥ 500** o 2xx sin `bin/nsu` → `SIN_RESPUESTA`. Sólo un 4xx explícito → `RECHAZADO`/`OCUPADO`. El código HTTP del F20 no es fiable: eco con 400, «RECHAZADA» con 500 después de aprobar. *Costo:* un cajero que no pasa la tarjeta a tiempo deja el cobro sin respuesta y lo resuelve un supervisor. Decisión a confirmar con Gabriel.
3. **Paso 2 y consulta con `paso1PuedeCobrar`**: nunca `RECHAZADO`/`OCUPADO` → `SIN_RESPUESTA`. La consulta Dinelco arma el cuerpo con `bin/nsu/monto` si falta `cuerpoPaso2` (intento recuperado en `ESPERANDO_PASO2`).
4. **Descartar** un intento de una operación con `paso1PuedeCobrar` exige `verificadoEnPos` (casilla «revisé el reporte del POS: no figura»). El eco solo no alcanza.
5. **Registrar con el comprobante**:
   - Datos: autorización, referencia y **últimos 4 obligatorios**. El **monto del ticket** tiene que coincidir con `monto`.
   - Origen: `SIN_RESPUESTA`, `DESCARTADO`, `SIN_COBRO` y `RECHAZADO`.
   - Referencia y autorización se comparan normalizadas (mayúsculas, sin espacios ni ceros a la izquierda).
   - Referencia repetida en otro intento, o venta con otro intento `APROBADO` → error, salvo `forzar` con el motivo. El motivo queda en `motivoRevision`.
   - Después del CAS se vuelve a chequear la referencia; si choca, se revierte.
   - Botón en el diálogo del cajero sólo con `POS_RESOLVER_COBROS`. Sin el permiso, el texto dice «llamá a un supervisor». Confirmación final con `ConfirmationDialogComponent`.
   - `resolucion = 'COMPROBANTE'` → `anularCobro` por API bloqueado (sólo manual).
6. List: `f.puedeRegistrarComprobante` precalculado, dentro del `*appHasPermission` existente.
