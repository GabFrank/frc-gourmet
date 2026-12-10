# Contrato de la red de convenios (versión "1") — lado Gourmet

Fuente: FRC Comercial, rama `bot/ceo-frc-comercial/convenios-f4` (PRs #751→#759), consultado el 09/12/2026.
El cierre mensual está detallado en `docs/convenios/contrato-lote.md` de Comercial. Plan: `docs/planes/PLAN-red-convenios.md`.

## Transporte (F1)
- `POST <urlApi>/graphql`, solo https, cabecera `X-Convenio-Token: frc_cv_…`.
- Cuerpo: `{ "query": "mutation($uuid: String!, $tipo: String!, $payload: String!) { convenioRecibir(uuid: $uuid, tipo: $tipo, payload: $payload) }", "variables": { uuid, tipo, payload } }`.
  `payload` es el JSON del mensaje serializado como texto. El emisor se sabe por la clave.
- Lecturas: `convenioPing { nombre ruc versionContrato empresaParId }`, `convenioLoteEstado(uuids)`,
  `convenioEstadoFuncionarios(idsRemotos)` (estas dos, en G3/G4).
- Respuestas: `data.convenioRecibir` = `"OK"` (aplicado) o `"DUPLICADO"` (ese uuid ya estaba, no se aplica).
  Error: `errors[0].message`; si contiene `PERMANENTE: `, quien envía no reintenta.
- Clave: token opaco. Cada empresa emite la clave con la que la llama la otra y guarda solo su SHA-256.
  Puede haber varias activas para rotar. Con la red apagada se rechaza siempre.
- Bandeja de salida: «al menos una vez», reenvío con el mismo uuid; espera 60, 120, 240 s… hasta 1 h;
  20 intentos; 2 s conexión y 5 s respuesta. El receptor registra el uuid en la misma transacción que el efecto.

### En Gourmet (G1)
- Receptor: `electron/server/red-routes.ts` (`POST /graphql` mínimo: solo `convenioRecibir` y `convenioPing`;
  apagado → 404; sin clave válida de empresa par activa → 401; otra operación → error permanente).
- Servicio: `electron/services/red/red-convenios.service.ts` (claves, bandeja, recepción idempotente, registro
  de manejadores por tipo). Worker: `red-convenios.worker.ts` (solo en modo servidor, cada 30 s).
- Clave saliente (la que emitió la otra empresa): en el llavero del sistema (keytar), nunca en la base.
- Tablas: `red_empresas_par`, `red_claves_entrantes`, `red_envios`, `red_recibidos`; interruptor
  `empresa.red_convenios_habilitada` (false por defecto).

## Mensajes
| Fase | Tipos | Campos del payload |
|---|---|---|
| F1 | `PING` | — |
| F2a | `DEUDA_PROPUESTA` | uuid, tipo (SALDO_INICIAL/PRESTAMO), rucAcreedora, rucDeudora, monedaIso, monto, fechaDocumento, fechaVencimiento, cuotas, interes, concepto, hash |
| F2a | `DEUDA_CONFIRMADA`, `DEUDA_RECHAZADA`, `DEUDA_ANULACION_PEDIDA`, `DEUDA_ANULADA`, `DEUDA_REVERSION_PEDIDA` | uuid, hash, motivo? |
| F2b | `MOV_INFORMADO`, `MOV_CONCILIADO`, `MOV_ANULADO` | uuid, deuda, tipo (DESEMBOLSO/PAGO/DEVOLUCION), monto, hash, monedaSalida?, montoSalida?, devuelve? |
| F2b | `MOV_DIFERENCIA`, `MOV_ANULACION_PEDIDA` | lo mismo + motivo |
| F2c | `COMP_PROPUESTA` | uuid, rucProponente, rucArbitra, monedaIso, monto, items[{deuda, monto}], hash |
| F2c | `COMP_CONFIRMADA`, `_RECHAZADA`, `_RETIRADA`, `_ANULACION_PEDIDA`, `_ANULADA`, `_ANULACION_RECHAZADA` | uuid, motivo? |
| F2c | `COMP_RETIRO_PEDIDO` | uuid, hash |
| F3 | `FUNC_ALTA` | idRemoto, tipoDoc (RUC si tiene «-», si no CI), documento, documentoCanonico?, nombre, version, fechaIngreso |
| F3 | `FUNC_BAJA` | idRemoto, version, fechaEgreso |
| F4 | `LOTE_*` | ver contrato-lote.md |

## Hashes (SHA-256 hex) — `electron/services/red/contrato-hash.ts`
- **Deuda**: `v1|uuid|tipo|rucAcreedora|rucDeudora|MONEDA|monto(escala de la moneda: PYG 0, resto 2; sin redondear)|fechaDocumento|fechaVencimiento|cuotas|interes(escala 4 HALF_UP)|concepto(trim Java + NFC)`.
- **Movimiento**: `uuid|deudaUuid|tipo|monto(escala 2 sin redondear, también PYG: 1500000.00)|devuelve`, uuids en minúscula, `devuelve` null = vacío.
- **Compensación**: `uuid|rucProp|rucArb|iso|monto(escala 2 HALF_UP)|` + ítems `deuda:monto(escala 2 HALF_UP)` ordenados como `String.compareTo` y unidos con `;`.
- **Lote**: ver contrato-lote.md. Fechas con `LocalDateTime.toString()` de Java (sin `:00` de segundos, fracción en
  3/6/9 dígitos). `fechaVenta` = creación de la venta a crédito en hora de Asunción.
- Vectores dorados (generados con la lógica Java de Comercial y RUC de prueba): `scripts/test-red-contrato-hash-e2e.ts`.

## Deudas entre empresas en Gourmet (G2a)
- Tablas `red_deudas` (una copia por empresa, mismo uuid) y `red_deuda_eventos` (historial). Estados y reglas iguales a
  `DeudaEmpresaService` de Comercial: PROPUESTO → CONFIRMADO → APLICADO; RECHAZADO; ANULACION_PENDIENTE → ANULADO;
  DESCUADRE (confirmación con otro hash) → la proponente pide `DEUDA_REVERSION_PEDIDA` y la árbitra revierte.
- Solo confirma o rechaza la empresa que no propuso; la proponente pide la anulación. Una confirmación que se adelanta a
  la propuesta es error reintentable; hash que no coincide o RUC ajenos, error permanente.
- Al aplicar: acreedora → CxC tipo `OTRO` (una cuota, descripción «CONVENIO RED …») al cliente de la empresa par y
  CARGO en su cuenta (en moneda extranjera, en guaraníes con la cotización oficial de compra más reciente); deudora →
  CxP tipo `OTRO` al proveedor de la empresa par. Tipo `OTRO` y no uno nuevo porque en SQLite la columna `tipo` tiene un
  CHECK del Baseline; lo que las identifica es `red_deudas.cuenta_por_cobrar_id / cuenta_por_pagar_id`.
- Si falta el cliente, el proveedor o la cotización, queda CONFIRMADO con el error a la vista y se reintenta con
  «Aplicar de nuevo».
- Esas cuentas no se cobran, pagan ni cancelan por las pantallas comunes (cuotas, lote, pago y cobro consolidado,
  cancelaciones): se gestionan desde la red (G2b). Si se pasan a manual (`manual_desde`), vuelven a las pantallas comunes.
- `CONVENIO` solo nace de un lote de cierre (G4): `proponerDeuda` con `desdeLote` y uuid fijo; al recibirla se acepta
  solo si es `deudaUuidLote` de un lote EMPLEADORA CONFIRMADO/APLICADO del par, y se confirma sola si el monto = total.

## Pagos entre empresas en Gourmet (G2b)

Réplica de `DeudaMovimientoService` de Comercial (F2b). Código: `electron/services/red/red-movimiento.service.ts`,
tabla `red_deuda_movimientos` (migración 1795700000000), IPC `red-convenios-mov-*` (RED_CONVENIOS_TESORERIA o ADMIN).

- Tipos: `DESEMBOLSO` (la acreedora de un PRESTAMO), `PAGO` (la deudora), `DEVOLUCION` (quien recibió y concilió;
  lleva `devuelve` = uuid del original). Lado `EMISOR` (manda la plata) / `ARBITRO` (la recibe y decide).
- Estados: `INFORMADO`, `CONCILIADO`, `DIFERENCIA`, `ANULACION_PENDIENTE`, `ANULADO`. Vigentes (cuentan para saldo y
  topes): todos menos ANULADO.
- Mensajes: `MOV_INFORMADO` (emisora → árbitra), `MOV_CONCILIADO` y `MOV_DIFERENCIA` (árbitra → emisora),
  `MOV_ANULACION_PEDIDA` (emisora → árbitra; si ya estaba conciliado, la árbitra responde `MOV_CONCILIADO`),
  `MOV_ANULADO` (árbitra → emisora; recién ahí la emisora revierte su salida).
- Payload: `{uuid, deuda, tipo, monto, hash[, monedaSalida, montoSalida]}` (+ `devuelve` en DEVOLUCION, + `motivo` en
  DIFERENCIA / ANULACION_PEDIDA). `monto` en la moneda de la deuda con 2 decimales.
- Hash: `uuid|deuda|tipo|monto(2 decimales, sin redondeo)|devuelve` (vacío si no hay), uuids en minúscula.
- Recepción: MOV_INFORMADO con el mismo uuid y el mismo hash → no hace nada (DUPLICADO a nivel bandeja); con otro
  hash, hash que no coincide o tipo que no corresponde al rol → error permanente. Lo demás antes del INFORMADO → reintento.
- Conciliar con diferencia (|informado − recibido| > 1 en PYG o 0,01 en otra moneda): motivo obligatorio
  `COMISION_BANCARIA` o `DIFERENCIA_CAMBIO` y tope = min(1 % del monto, ₲ 50.000). En otra moneda los ₲ 50.000 se
  convierten con la `compraOficial` más reciente (MonedaCambio) y se redondean a 2 decimales hacia abajo; sin
  cotización vale solo el 1 %. Fuera del tope: la árbitra rechaza (`DIFERENCIA`) y la emisora anula y rehace.
- Topes de la emisora: un PAGO no supera el saldo abierto; los DESEMBOLSOS no superan el préstamo.
- Idempotencia local: registrar con el mismo `movUuid` devuelve el movimiento existente.
- `desdeRedConvenios` (habilita pagar/cobrar la CxP/CxC DEUDA) lo pasa solo el servicio de la red; los IPC arman la
  plata campo por campo y las pantallas comunes siguen frenadas (`test:red-convenios-mov` [8]).

## Compensación de saldos cruzados (F2c / G2c)
Estado: implementado. Tablas `red_compensaciones`, `red_compensacion_items`, `red_compensacion_eventos` (migración
1795750000000); servicio `electron/services/red/red-compensacion.service.ts`; IPC `red-convenios-comp-*` (solo
RED_CONVENIOS_ADMIN); e2e `npm run test:red-convenios-comp` (SQLite y Postgres con `RED_PG_B`).
Asientos: igual que G2b, el asiento contable de cada ítem va por `usarAsientosComp` (flag `desdeRedConvenios`, sin
caja); por defecto solo marca `aplicado_en`, que es lo que baja el saldo abierto de la deuda.

Protocolo igual a `CompensacionService` de Comercial:
- `COMP_PROPUESTA` (uuid, rucProponente, rucArbitra, monedaIso, monto, items[{deuda, monto}], hash). `deuda` es el
  uuid en minúscula; montos con 2 decimales HALF_UP. Hash `hashCompensacion` (contrato-hash.ts, vectores dorados):
  `uuid|rucProp|rucArb|iso|monto|` + ítems `deuda:monto` ordenados y unidos con `;`.
- Respuestas con `{uuid, motivo?}`: `COMP_CONFIRMADA`, `COMP_RECHAZADA` (motivo obligatorio), `COMP_RETIRO_PEDIDO` →
  `COMP_RETIRADA` (o `COMP_CONFIRMADA` si la árbitra ya había confirmado), `COMP_ANULACION_PEDIDA` → `COMP_ANULADA` o
  `COMP_ANULACION_RECHAZADA`. Un retiro de una propuesta nunca registrada deja una lápida RETIRADO.
- Estados: PROPUESTO, RETIRO_PENDIENTE, CONFIRMADO, APLICADO, DESCUADRE, ANULACION_PENDIENTE, RECHAZADO, RETIRADO,
  ANULADO. Con reserva (deudas bloqueadas para pagos): PROPUESTO, RETIRO_PENDIENTE, CONFIRMADO, DESCUADRE,
  ANULACION_PENDIENTE.
- Ítems: solo deudas APLICADO, no manuales, del mismo par y moneda; los dos lados (ACREEDORA y DEUDORA) suman lo
  mismo y cada ítem ≤ saldo abierto. Aplicar baja la CxC y la CxP DEUDA sin mover caja; lo aplicado y no revertido
  resta del saldo abierto. Anular es de común acuerdo y revierte lo aplicado.

## Documento canónico (F3)
CI: solo dígitos, sin ceros a la izquierda. RUC: `numero-DV` (sin DV = inválido). Otro: sin espacios ni puntos, en mayúsculas.

## Alta y baja de funcionarios en Gourmet (G3)
Código: `electron/services/red/red-vinculo.service.ts`, `documento-canonico.ts` (espejo de `DocumentoCanonico.java`),
tabla `convenio_vinculo` (migración 1795800000000). Test: `npm run test:red-convenios-vinculo` (`RED_PG_B=<base>` para B en Postgres).

- **Payload** (igual que `ConvenioFuncionarioEmisor`). `FUNC_ALTA`: `idRemoto` (id del funcionario, texto), `tipoDoc`
  (CI/RUC/OTRO), `documento`, `documentoCanonico` (si es válido), `nombre`, `version`, `fechaIngreso` (AAAA-MM-DD).
  `FUNC_BAJA`: `idRemoto`, `version`, `fechaEgreso`. Nada de sueldo, cargo ni contacto.
- **Versión**: en Gourmet son ms desde epoch (bigint, monotónica). En la recepción, `version <= guardada` se descarta y
  responde OK. Una baja sin vínculo se registra (BAJA) para descartar un alta vieja que llegue después.
- **Recepción FUNC_ALTA** (clave par + idRemoto): documento inválido o de relleno (`esRelleno` de Comercial: menos de 5
  dígitos, todos iguales, 123123…, 12345…12345678) → `REVISAR`; más de una persona/cliente con el canónico → `REVISAR`;
  una → `VINCULADO` y entra al convenio del par (`red_empresas_par.convenio_id`) sin tocar su crédito; ninguna → crea
  Persona + Cliente con crédito apagado y límite 0, en el convenio del par, estado `PENDIENTE_APROBAR`. Más de
  `TOPE_ALTAS_DIA` (50) altas automáticas por par y día → `REVISAR`. Un vínculo resuelto a mano (`MANUAL:`) no lo pisa un alta.
- **Recepción FUNC_BAJA**: estado `BAJA`, cliente con crédito apagado y límite 0. No borra ni toca deuda.
- **Saliente**: `create-funcionario`, `egresar-funcionario` y la liquidación final encolan `FUNC_ALTA`/`FUNC_BAJA` a cada
  par activa en la misma transacción (con la red apagada, nada).
- **Lectura** `convenioEstadoFuncionarios(idsRemotos)` en `/graphql` (clave par, máx. 2000): `ACTIVO`, `INACTIVO` con
  `fechaEgreso`, o `SIN_ADHESION` (id inválido o inexistente).
- **IPC** (RED_CONVENIOS_ADMIN): `red-convenios-vinculo-listar`, `-aprobar(id, limite)`, `-revisar(id, motivo)`,
  `-vincular(id, clienteId)`, `-autorizacion(id, autorizado)`.
- **Diferencias con Comercial**: Comercial activa el crédito solo (límite del par) y lleva `cliente_previo` con
  `credito = max(propio, convenios)`; Gourmet deja `PENDIENTE_APROBAR` y el límite lo pone una persona. Comercial manda
  solo a pares con adhesión del funcionario; Gourmet todavía no tiene adhesión y manda a todas las pares activas.

## Para Gourmet en el lote
`sucursalId` y `cuotaSucursalId` van null (Gourmet es de una sucursal; aceptado por Comercial). `cuotaId` es el id
de `cuentas_por_cobrar_cuotas`, único.

## Cierre mensual por lote en Gourmet (G4)
Código: `electron/services/red/red-lote.service.ts`; tablas `red_lotes` (una fila por lote y `rol` ACREEDORA/EMPLEADORA,
único por `(uuid, rol)`), `red_lote_items`, `red_lote_eventos` (migración 1795900000000). Test:
`npm run test:red-convenios-lote` (`RED_PG_B=<base>` en Postgres).
- **Acreedora**: `armarLote(par, periodo)` deja un BORRADOR con una línea CONSUMO por cuota abierta (PENDIENTE/PARCIAL)
  de CPC `CREDITO_VENTA` ACTIVA de un cliente con vínculo VINCULADO al par, cuya venta (`ventas.created_at`, pasado a
  hora de Asunción) cae en `[inicio, corte)`; `inicio`/`corte` = primer día del mes y del siguiente a las 00:00
  (`2026-11-01T00:00`). Monto = remanente de la cuota (escala 0). Una cuota ya en otro lote no anulado no se repite.
  Si el último lote APLICADO del par tuvo total < 0 y no viajó, entra un ARRASTRE con `ajusteDe` = uuid de ese lote.
  `proponerLote` encola LOTE_PROPUESTO. LOTE_OBSERVADO de la versión vigente saca los ítems observados y re-propone
  v+1; LOTE_CONFIRMADO de versión vieja se ignora y se reenvía la vigente; con hash distinto es error.
- **Empleadora**: LOTE_PROPUESTO recalcula hash y suma de ítems = total (si no, error permanente) y guarda la copia;
  una versión ≤ a la guardada se ignora.
- Lectura `convenioLoteEstado(uuids)`: `[{uuid, version, estado, hash}]` de los lotes de ese par (hasta 200 uuids).
- Deuda del lote: uuid v3 (`nameUUIDFromBytes`) de `convenio-lote-deuda:<lote>:<version>` (`deudaUuidLote`).
- **Aplicar (acreedora)** `aplicarLote` desde CONFIRMADO: revalida cada CONSUMO (CPC ACTIVA, cuota PENDIENTE/PARCIAL,
  remanente ≥ monto); si algo cambió saca esos ítems, v+1 y re-propone (queda PROPUESTO). Si no, cobra cada cuota sin
  mover caja ni banco (`aplicarCobroConsolidadoCpc` sin pago consolidado: MovimientoCliente PAGO, baja el saldo del
  cliente; el id queda en `red_lote_items.movimiento_cliente_id`), crea la deuda CONVENIO (uuid `deudaUuidLote`,
  DEUDA_PROPUESTA) si total > 0 y encola LOTE_APLICADO `{uuid, version, hash, deudaUuid}` (null si total ≤ 0: el saldo
  viaja como ARRASTRE en el lote siguiente).
- **Revisión (empleadora)** `revisarLote` (IPC confirmar/observar): con observados → OBSERVADO y LOTE_OBSERVADO
  `{uuid, version, items:[{itemUuid, motivo}]}`; si no → CONFIRMADO y LOTE_CONFIRMADO `{uuid, version, hash}`. Al
  confirmar, `descuento_liquidacion` = `descuento` explícito o la autorización guardada en un `red_vinculo` del par
  con `id_remoto` = id local del funcionario y `autorizacion_descuento` (en la empleadora el vínculo se usa como marca;
  `cliente_id` null). LOTE_APLICADO → APLICADO (verifica versión, hash y deudaUuid esperado).
- **Liquidación**: concepto `CONSUMO_CONVENIO` (DESCUENTO, `referencia_tipo` `RED_LOTE_ITEM`, `referencia_id` = ítem):
  entran los CONSUMO confirmados con descuento de lotes CONFIRMADO/APLICADO del funcionario sin otra liquidación;
  se reservan con `liquidacion_id`, que se libera al regenerar, borrar el ítem o anular la liquidación. Sin
  autorización quedan para cobrar aparte.
- **Anulación** de un APLICADO: acreedora `pedirAnulacionLote` → ANULACION_PEDIDA y LOTE_ANULACION_PEDIDA. La
  empleadora rechaza (LOTE_ANULACION_RECHAZADA `{uuid, version, motivo}`) si un ítem está en una liquidación no
  ANULADA o la deuda tiene compensaciones vigentes o pagos/cobros; si no, anula su deuda y su copia y responde
  LOTE_ANULADO. La acreedora anula la deuda, reabre las cuotas (`revertirCobroConsolidadoCpc`: AJUSTE_POSITIVO y
  saldo repuesto) y queda ANULADO; con el rechazo vuelve a APLICADO con el motivo.
- IPC: `red-convenios-lote-listar|detalle` (RRHH_LIQUIDACION_GENERAR o RED_CONVENIOS_ADMIN),
  `armar|proponer|aplicar|anular` (RED_CONVENIOS_ADMIN), `revisar|confirmar|observar` (RRHH_LIQUIDACION_GENERAR o ADMIN).
- Diferencias con Comercial: una tabla para los dos roles; BORRADOR antes de PROPUESTO; el cobro sin caja no crea un
  CobroConsolidado (`red_lotes.cobro_id` queda null): la referencia para reabrir es el movimiento por ítem.
