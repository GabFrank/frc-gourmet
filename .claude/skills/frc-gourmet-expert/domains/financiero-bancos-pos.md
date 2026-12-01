# Dominio: Bancos, Cheques, POS

## Cuenta Bancaria

`CuentaBancaria`:

```typescript
{
  nombre, banco, numeroCuenta
  tipoCuenta: TipoCuentaBancaria        // CORRIENTE | AHORRO
  moneda: Moneda
  saldo: decimal(14,2)                  // disponible
  saldoReservado: decimal(14,2)         // comprometido (cheques diferidos emitidos)
  titular?, alias?
  activo: boolean (default true)
}
```

**Tres saldos visibles** en UI:
- `saldo`: actual disponible.
- `saldoReservado`: dinero comprometido (cheques diferidos emitidos pero no cobrados).
- `saldoFuturo`: `SUM(montoEsperado)` de `AcreditacionPos` con estado PENDIENTE para esa cuenta. Calculado on-the-fly por handler `get-cuenta-bancaria-resumen`.

**Actualización del saldo**:
- `EntradaVaria` destino banco: suma directa a `cuentaBancaria.saldo`.
- `OperacionFinanciera DEPOSITO_BANCARIO`: suma a destino.
- `OperacionFinanciera RETIRO_BANCARIO`: resta de origen.
- `OperacionFinanciera TRANSFERENCIA_BANCARIA`: resta de `cuentaBancariaOrigen.saldo` (SALIDA_MANUAL) + suma a `cuentaBancariaDestino.saldo` (ENTRADA_MANUAL), sin tocar Caja Mayor. Puede ser multi-moneda (montoDestino con cotización). Ver [financiero-caja-mayor.md](financiero-caja-mayor.md).
- Cheque cobrado: resta de `cuentaBancaria.saldo` (handler `cobrar-cheque` en banking.handler.ts).
- AcreditacionPos auto-procesada: suma `montoEsperado` a `cuentaBancaria.saldo`.
- `acreditar-transferencia-bancaria`: suma instantánea al saldo (cobro con transferencia/PIX; sin comisión, no crea AcreditacionPos).

⚠️ **No usa `actualizarSaldoCajaMayor()`** — es directo al campo. Auditar manualmente si hay descuadres.

`saldoReservado`: incrementa al emitir cheque diferido (handler `emitir-cheque`), decrementa al cobrar o anular ese cheque diferido (con piso en 0).

## MovimientoBancario

Anotación manual de movimientos en cuenta bancaria (separado de Caja Mayor):

```typescript
{
  cuentaBancaria
  tipoMovimiento: ENTRADA_MANUAL | SALIDA_MANUAL | AJUSTE_POSITIVO | AJUSTE_NEGATIVO
  monto, fecha, numeroComprobante
  anulado: boolean
}
```

No se vincula a CajaMayorMovimiento → reconciliación manual con extracto bancario.

## Chequeras

`Chequera`:

```typescript
{
  cuentaBancaria
  numeroInicial, numeroFinal, siguienteNumero
  estado: ChequeraEstado     // ACTIVA | AGOTADA | ANULADA
}
```

Validación al emitir cheque: `siguienteNumero ≤ numeroFinal`. Si no, `estado=AGOTADA`.

## Cheques

`Cheque`:

```typescript
{
  chequera
  cuentaBancaria
  numeroCheque                 // de la chequera
  monto, moneda, beneficiario
  proveedor?: Proveedor
  fechaEmision: datetime
  fechaPago?: datetime         // si es diferido
  fechaCobro?: datetime
  estado: ChequeEstado          // EMITIDO | DIFERIDO | COBRADO | ANULADO
  esDiferido: boolean           // define el flujo (postfechado), NO se infiere de fechaPago
  cajaMayor?: CajaMayor
  formaPago?: FormasPago
  observacion?, motivoAnulacion?
}
```

> Estado de cheque se decide por el flag `esDiferido` del payload (NO por comparar `fechaPago`). Permiso requerido en los 3 handlers: `BANCOS_GESTIONAR`.

### Emitir cheque (`emitir-cheque`)

Transacción atómica:
1. Validar chequera ACTIVA.
2. Crear Cheque.
3. **Si NO diferido** (estado inicial EMITIDO): restar `cuentaBancaria.saldo -= monto`; si vienen `cajaMayorId`+`monedaId`+`formaPagoId`, crear `CajaMayorMovimiento` EGRESO_CHEQUE + `actualizarSaldoCajaMayor`; luego marcar el cheque como **COBRADO** con `fechaCobro = now` (el cheque a la vista se considera cobrado al emitirse).
4. **Si DIFERIDO**: incrementar `cuentaBancaria.saldoReservado += monto`. No toca `saldo` ni Caja Mayor hasta el cobro.
5. Avanzar `chequera.siguienteNumero` (si supera `numeroFinal`, chequera → AGOTADA).

### Cobrar cheque (`cobrar-cheque`) — para diferidos

1. Validar que no esté ya COBRADO/ANULADO.
2. Si era DIFERIDO: liberar `saldoReservado -= monto` (con piso en 0).
3. Restar `cuentaBancaria.saldo -= monto`.
4. Si el cheque tiene `cajaMayor`+`moneda`+`formaPago`: crear `CajaMayorMovimiento` EGRESO_CHEQUE + `actualizarSaldoCajaMayor`.
5. Cheque.estado → COBRADO, `fechaCobro = now`.

### Anular cheque (`anular-cheque`)

1. Bloquea si el cheque ya está COBRADO o ANULADO.
2. Si era DIFERIDO: liberar `saldoReservado -= monto` (piso en 0).
3. Cheque.estado → ANULADO, guarda `motivoAnulacion`.
   - **No** genera contra-movimiento en Caja Mayor (un cheque a la vista ya queda COBRADO al emitirse, así que no es anulable por esta vía).

## Máquinas POS

`MaquinaPos`:

```typescript
{
  nombre
  proveedor?: string                   // nombre del operador (texto libre)
  cuentaBancaria: CuentaBancaria       // donde se acreditan ventas
  porcentajeComision: decimal(5,2)     // 2.50%
  minutosAcreditacion: int             // 1440 (24h), 4320 (3 días), etc.
  activo: boolean (default true)
}
```

Además (2026-12): `autoAcreditar` (#320) y las columnas del **POS integrado** — `integracion`, `host`, `puerto`, `configJson`, `codigoTerminal`, `codigoComercio`, `dispositivo` (preselección), `codigoBarra` (único), `permitirManualSiFalla`. Ver la sección [POS integrado](#pos-integrado-cobrar-mandando-el-monto-al-pos).

## AcreditacionPos

Cobro de venta con máquina POS → se crea una AcreditacionPos PENDIENTE. Tras `minutosAcreditacion` se acredita automáticamente.

> El disparo ocurre en `cobrar-venta-dialog.component.ts` (handler `create-acreditacion-pos` vía `RepositoryService.createAcreditacionPos`), una por cada detalle de pago que use una máquina POS. La llamada es **no-blocking** (si falla, loguea y no aborta el cobro). NO está cableado dentro de `ventas.handler.ts`.

```typescript
{
  maquinaPos
  cuentaBancaria
  montoOriginal: decimal               // venta bruta
  montoComision: decimal(14,2)         // descuento operador (default 0)
  montoEsperado: decimal(14,2)         // almacenado; al crear = montoOriginal - montoComision
  montoAcreditado?: decimal            // lo que realmente llegó
  fechaTransaccion
  fechaEsperadaAcreditacion            // = fechaTransaccion + minutosAcreditacion
  fechaAcreditacionReal?
  estado: AcreditacionPosEstado        // PENDIENTE | ACREDITADO_AUTO | VERIFICADO | CON_DIFERENCIA
  diferencia?: decimal                 // montoAcreditado - montoEsperado (al verificar)
  verificadoPor?: Usuario, fechaVerificacion?
  ventaId?: int                        // sin FK constraint
}
```

### Scheduler automático

`startAcreditacionesScheduler(dataSource, 5)` corre en main process **cada 5 minutos**:

```typescript
async procesarAcreditacionesPendientes() {
  // SELECT * FROM acreditaciones_pos WHERE estado='PENDIENTE' AND fechaEsperadaAcreditacion <= NOW()
  for (const acred of pendientes) {
    cuentaBancaria.saldo += acred.montoEsperado;
    acred.montoAcreditado = acred.montoEsperado;  // asume sin diferencia
    acred.fechaAcreditacionReal = now;
    acred.estado = ACREDITADO_AUTO;
    save();
  }
}
```

### Verificación manual

`verificar-acreditacion-pos(id, montoAcreditado)` (permiso `BANCOS_GESTIONAR`): usuario compara con el extracto bancario. Transacción:
- `diferencia = montoAcreditado - montoEsperado`.
- Ajuste de saldo:
  - Si ya estaba ACREDITADO_AUTO (ya se sumó `montoEsperado`): ajusta `saldo += diferencia`.
  - Si aún PENDIENTE: suma `saldo += montoAcreditado` (el monto real).
- Guarda `montoAcreditado`, `diferencia`, `verificadoPor`, `fechaVerificacion`.
- Estado → VERIFICADO si `diferencia === 0`, sino CON_DIFERENCIA.

## Configuración por Caja Mayor: cuentas visibles

`CajaMayorConfiguracion.cuentasBancariasVisibles` (M:M) define qué cuentas aparecen como cards en `caja-mayor-detalle`. El **orden** de esas cards lo define `CajaMayorConfiguracion.cuentasBancariasOrden` (array JSON de ids), configurable por **drag & drop** en el diálogo `configurar-caja-mayor-dialog`. Ver [financiero-caja-mayor.md](financiero-caja-mayor.md).

Click en card de cuenta bancaria → abre `MovimientosCuentaBancariaDialogComponent` como **TAB** (componente híbrido). ID estable `cb-mov-{id}` evita duplicados.

## Páginas

`src/app/pages/financiero/caja-mayor/`:

- `bancos/`: `list-cuentas-bancarias`, `create-edit-cuenta-bancaria`, `crear-movimiento-bancario-dialog`, `movimientos-cuenta-bancaria-dialog` (tab/dialog híbrido).
- `cheques/`: `list-chequeras`, `create-edit-chequera`, `list-cheques`, `emitir-cheque`. (Cobrar/anular se disparan desde la lista de cheques vía sus handlers, sin componentes dialog dedicados.)
- `pos/`: `list-maquinas-pos`, `create-edit-maquina-pos`, y `acreditaciones/` con `list-acreditaciones-pos` + `verificar-acreditacion-dialog`.

## Handler banking.handler.ts (~916 líneas)

Cubre (handlers, sin números de línea fijos):
- CuentaBancaria CRUD (`get/create/update/delete-cuenta-bancaria`)
- MaquinaPos CRUD (`get/create/update/delete-maquina-pos`)
- AcreditacionPos: `get-acreditaciones-pos`, `get-acreditacion-pos`, `create-acreditacion-pos`, `procesar-acreditaciones-auto`, `verificar-acreditacion-pos`, `acreditar-transferencia-bancaria`, `get-acreditaciones-pendientes`
- MovimientoBancario: `get-movimientos-cuenta-bancaria`, `create-movimiento-bancario`
- Chequera CRUD (`get/create/update/delete-chequera`)
- Cheque: `get-cheques`, `get-cheque`, `emitir-cheque`, `cobrar-cheque`, `anular-cheque`

Además exporta (fuera de `ipcMain.handle`) `procesarAcreditacionesPendientes(dataSource)` y `startAcreditacionesScheduler(dataSource, 5)`, usados por el scheduler del main process.


## POS integrado (cobrar mandando el monto al POS)

Desde 2026-12 la caja puede **mandarle el monto a la máquina POS por la red**: el cliente paga en
el aparato y el cobro aprobado crea solo la línea de pago con autorización, referencia, tarjeta
enmascarada, marca y cuotas. Una máquina sin `integracion` se comporta exactamente como antes.

Primeros proveedores: **Dinelco (Bepsa, API «Feitian», puerto 9000)** y **Bancard (Caja POS
Android 2.0, puerto 3000)**. El análisis previo para FRC Comercial (manual, capturas reales del
laboratorio de Bancard) está en `frc-cicd/integracion-pos-api/`.

### Piezas

| Capa | Dónde |
| --- | --- |
| Contrato genérico (`DriverPos`, resultados, HTTP inyectable) | `electron/services/pos-integrado/tipos.ts` |
| Catálogo de operaciones (datos, compartido con el renderer) | `src/app/shared/utils/pos-operaciones.util.ts` |
| Base REST de dos pasos + dialectos | `electron/services/pos-integrado/drivers/` (`rest-dos-pasos.driver.ts`, `dialectos/feitian-dinelco.ts`, `dialectos/bancard-cajapos-a2.ts`, registro en `index.ts`) |
| Cliente HTTP con fase de falla | `electron/services/pos-integrado/http.ts` |
| Validación del host (SSRF) | `electron/services/pos-integrado/validar-host.ts` |
| Servicio de cobro (intentos, lock, CAS, recuperación, línea, anulación) | `electron/services/pos-integrado/cobro-pos.service.ts` |
| Lista blanca del ABM de la máquina | `electron/services/pos-integrado/maquina-pos-input.ts` |
| Canales `pos-*` | `electron/handlers/pos-integrado.handler.ts` |
| Entidades | `PosIntentoCobro` (`pos_intentos_cobro`), `PosIntentoCobroLog` (`pos_intentos_cobro_log`), `PagoDetalle.posIntentoId` (único) |
| UI | `shared/components/cobro-pos-dialog/`, rama en `cobrar-venta-dialog`, ABM `create-edit-maquina-pos` (sección «Cobro integrado»), `pages/financiero/caja-mayor/pos/cobros-pos/` (Bancos → Cobros con POS), aviso en `create-caja-dialog` |
| Simulador (tests y prueba manual sin el aparato) | `scripts/pos-simulador.ts` — `npm run pos:simulador -- --dialecto feitian --puerto 9000` |

**Sumar una empresa:** si habla el mismo esquema de dos pasos (paso 1 → `{bin, nsu}`, paso 2
autoriza), es un **dialecto** nuevo (rutas, cuerpos, nombres de campo, cómo consulta y anula) y
una línea en `drivers/index.ts`. Si es otro esquema (nube con polling, SDK), es un `DriverPos`
nuevo; reusa intento, lock, recuperación, UI y conciliación. Una operación que no esté en el
catálogo se agrega como **fila** del catálogo (código, etiqueta, medio de acreditación,
parámetros que pide). Nada fuera de los archivos del dialecto nombra a Dinelco o Bancard.

### Flujo

1. La forma de pago tiene máquinas. Se preselecciona la de **este dispositivo**
   (`maquinas_pos.dispositivo_id`), o la única; el cajero puede **escanear la etiqueta** del POS
   (`codigo_barra`, se resuelve con Enter).
2. Con una máquina integrada, «Agregar» pasa a **Cobrar en POS** (`CobroPosDialog`): eco, elegir
   operación (las que el driver declara), `pos-cobro-iniciar` → token **en el acto**, y polling
   cada 1 s a `pos-cobro-estado`. El ejecutor corre en el nodo con la base (standalone, o el server
   en modo cliente).
3. Aprobado → `createPagoDetalle({ posIntentoId })`: **la línea nace del intento** (valor, moneda
   y máquina del intento, nunca del cliente). Idempotente.
4. Venta en otra moneda: se convierte a la moneda de la cuenta de la máquina con la cotización
   del cobro (bloquea si no hay cotización real) y se guarda `montoOrigen`/`cotizacion`.

### Estados

`CREADO → ENVIADO_PASO1 → ESPERANDO_PASO2 → ENVIADO_PASO2 → APROBADO`; terminales `RECHAZADO`,
`ERROR` (no salió nada), `SIN_COBRO` (el protocolo garantiza que no cobró: p. ej. se perdió la
lectura del paso 1 de un POS que autoriza en el paso 2 — **no aplica al F20**, ver abajo), `CANCELADO`, `DESCARTADO`, `ANULADO`,
`ANULACION_SOLICITADA`. **`SIN_RESPUESTA`** (salió el pedido y no volvió nada interpretable)
**retiene el lock** y bloquea la venta.

### Reglas que sostienen el diseño (y su porqué)

- **`conexion` vs `enviado`.** El cliente HTTP dice en qué fase falló: sin conexión el POS no
  recibió nada (se puede reintentar); con el cuerpo enviado y sin respuesta, el POS pudo cobrar.
  Ante la duda, `enviado`.
- **Interpretar la respuesta nunca libera el POS por error.** Mensaje negativo («NO APROBADA»,
  «INSUFICIENTE»…) → rechazo; positivo → aprobado; sin mensaje claro: con código de autorización
  → aprobado **a revisar**, sin código → `SIN_RESPUESTA`. Antes «TRANSACCION NO APROBADA» contaba
  como aprobado porque contiene «APROBAD».
- **Lock por máquina en la base**: `lock_maquina_pos_id` único (varios NULL conviven en los dos
  drivers). Se libera sólo en estados terminales.
- **Transiciones compare-and-set** con `repo.update({id, estado: In(desde)})` + `affected`.
  Nada de `save()` ni SQL crudo para mover estados.
- **Una línea por cobro**: índice único `pagos_detalles.pos_intento_id` + reclamo en el intento
  (`pago_detalle_id = 0` mientras se crea la línea, `-1` mientras se anula). Sin transacciones en
  SQLite a propósito (`tx.utils.ts`, M5). Un reclamo **reciente** se respeta (30 s; anulación 5 min):
  puede ser otra petición en curso; uno viejo lo repara `repararVinculo` al leer.
- **Sin respuesta bloquea la venta, incondicionalmente**: `updateVenta`→CONCLUIDA, cierre de mesa
  y `cobrar-venta-credito` llaman `assertSinCobrosPosPendientesVenta` (sin flag opt-in); con un
  cobro en curso o sin respuesta tampoco se carga otro pago en esa venta.
- **Aprobado tardío no se pierde**: si llega después de declararlo sin cobro (o de una
  recuperación), queda `APROBADO` sin línea y a revisar.
- **El POS puede cobrar en el paso 1 (`paso1PuedeCobrar`)**: el F20 de Dinelco aprueba al contestar el
  paso 1; el paso 2 sólo entrega el resultado y puede dar 500 «RECHAZADA, VUELVA A INTENTAR» con la
  venta ya aprobada (lab 2026-12-01, intentos #10 y #14). Es un dato **por operación** del dialecto
  (`RutaOperacionDialecto.paso1PuedeCobrar`, sólo tarjetas en Feitian) y del contrato
  (`DriverPos.paso1PuedeCobrar(op)`). Con él:
  - paso 1 sin respuesta, con ≥ 500 o sin `bin/nsu` → `SIN_RESPUESTA` (sólo un 4xx es rechazo);
  - el paso 2, la consulta y un paso 2 que ni conecta nunca terminan en rechazo/ERROR → `SIN_RESPUESTA`;
  - la recuperación deja `SIN_RESPUESTA` lo que quedó en el paso 1 o esperando el 2;
  - declarar sin cobro exige `verificadoEnPos` (buscarlo en «Consultar transacción» del POS).
  Un POS que no lo declare conserva el comportamiento anterior (paso 1 perdido = `SIN_COBRO`).
- **Registrar con el comprobante** (`pos-cobro-registrar-comprobante`, `POS_RESOLVER_COBROS`): el POS
  cobró y no lo confirmó → el supervisor carga autorización, boleta, últimos 4 y el monto del ticket
  (tiene que ser el del cobro). Desde `SIN_RESPUESTA`, `DESCARTADO` (corrige un «sin cobro» por error),
  `SIN_COBRO`, `RECHAZADO` o `ERROR`. Boleta o autorización ya usadas (normalizadas) o venta con otro
  aprobado frenan salvo `forzar`; se re-chequea después del CAS y el segundo se revierte. Queda
  `APROBADO` sin línea, **a revisar**, `resolucion = COMPROBANTE` (vincular no la pisa) y **no se anula
  por API**. El F20 puede imprimir un ticket con la boleta de la venta anterior: por eso el freno.
- **Recuperación** al arrancar y cada minuto, sólo de lo que lleva **más de 8 minutos quieto**:
  puede haber varias PC standalone sobre el mismo Postgres y un intento reciente estar vivo en
  otra. Paso 2 enviado → `SIN_RESPUESTA`; paso 1 de dos pasos → `SIN_COBRO` (o `SIN_RESPUESTA` si
  `paso1PuedeCobrar`); creado → `ERROR`.
- **`facturaNro` por reloj** (13 dígitos Dinelco, 10 Bancard), monótono y único, con reintento
  ante choque: una secuencia retrocede con un restore y un número repetido podría «recuperar» un
  cobro viejo.
- **Consultar**: Dinelco reenvía **sólo el paso 2** (reenviar un QR/billetera sería iniciar otro
  cobro: duda 1 de Bepsa abierta). Bancard busca entre las últimas aprobadas **por monto**,
  excluye las boletas de otros cobros, y lo encontrado **lo confirma un supervisor**
  (`pos-cobro-consultar` con `confirmar`): dos clientes con el mismo monto no se cruzan.
- **Declarar sin cobro** (`POS_RESOLVER_COBROS`) primero hace eco: con el POS ocupado o caído pide
  `forzar` y observación. Si el POS puede cobrar en el paso 1, además `verificadoEnPos`: el eco no
  prueba que la venta no haya quedado aprobada.
- **Huérfanos** (aprobado sin línea): aparecen al reabrir el cobro de la venta, en Bancos →
  Cobros con POS y como aviso en el cierre de caja. **No bloquean el cierre** (un cobro Dinelco
  sólo se anula llamando a Bepsa). Quitar una línea con POS o cancelar la venta los produce;
  **quitarla es de supervisor** (si no, se cambia tarjeta por efectivo).
- **Carga a mano en una máquina integrada**: sólo si la máquina lo permite **y** el POS falló en
  los últimos 15 minutos (queda en el log). Una forma de pago con máquinas integradas exige
  elegir la máquina, y un update no pasa una línea común a una máquina integrada.
- **Canales abiertos**: `getFormasPago` y el escaneo no publican host, puerto ni datos del
  comercio; los pendientes de una caja salen sin tokens; el eco de un borrador sólo dice sí/no.
- **Host**: IPv4 privada o nombre que resuelva a una, validado al guardar y **al enviar**
  (resolviendo el nombre). Loopback sólo con la app sin empaquetar o
  `FRC_POS_PERMITIR_LOOPBACK=1` (simulador).
- **Titular**: el nombre se recorta a la inicial en cualquier clave sensible y profundidad antes
  de guardar la respuesta y el log.
- **Medio de acreditación**: lo dice el catálogo (QR, billeteras y SPI → `QR`); en tarjetas, el
  emisor que informa el POS; si no, el que eligió el cajero.

### Lo visto con el F20 real (Dinelco, app 1.3.2893, 2026-12-01)

- En la WiFi local, `192.168.0.129:9000`. **Necesita además los datos móviles** para autorizar: sin
  ellos el paso 2 da 500 «RECHAZADA, VUELVA A INTENTAR».
- Eco: **HTTP 400** con `{"status":"OK","mensaje":"POS conectado correctamente"}`: manda el cuerpo.
- Pasos 1 y 2 contestan **202**. Aprobación: `mensajeDisplay` «TRANSACCION APROBADA», `codigoComercio`
  con ceros a la izquierda (`000000000100471`; el cotejo los ignora), `nombreCliente` ya recortado
  («F.»), `issuerId` `DC` = DINELCO CRÉDITO.
- Errores: 500 `{"statusCode":500,"error":"error","message":"…"}`. Paso 1 a los ~30 s si no se pasa
  la tarjeta (o sin papel): no figura en el reporte del POS.
- **Autoriza en el paso 1** (ver `paso1PuedeCobrar`). El comprobante de un cobro cuyo paso 2 falló salió
  con la boleta y autorización del cobro anterior.
- El simulador (`scripts/pos-simulador.ts`, dialecto feitian) imita todo esto; `<paso>:<modo>` por
  stdin cambia sólo el próximo pedido de ese paso.

### Sin verificar (contra el aparato)

- **Dinelco**: con el F20 sólo se vio **tarjeta al contado**. Cuotas, QR, billeteras, SPI, puntos y la
  consulta (reenviar el paso 2: a las 15:57 el F20 no contestó en 75 s) siguen sin ver. Abiertas con
  Bepsa: por qué el paso 2 da 500 después de aprobar, cómo consultar por `facturaNro`, qué devuelve
  un rechazo real del autorizador, cómo se liquidan canje de puntos y billeteras.
- **Bancard**: eco, paso 1, rechazo y «transacción en proceso» están verificados en laboratorio;
  una aprobación real, la consulta con resultados, la anulación y el QR no (las tarjetas de prueba
  no aprobaban).
- **Adelanto de efectivo**: los drivers lo declaran, la caja no lo ofrece (es egreso de caja, no
  cobro): falta la definición contable.

Tests: `npm run test:pos-drivers` (sin base), `test:pos-integrado` (handlers + simulador; Postgres
con `POS_PG=<base>`), `test:pos-integrado-migracion`. Manual:
`docs/testing/TESTING-CHECKLIST-POS-INTEGRADO.md`.
