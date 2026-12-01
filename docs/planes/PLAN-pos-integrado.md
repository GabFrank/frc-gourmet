# Plan — POS integrado: cobrar con la máquina POS mandándole el monto por la red

Estado: **borrador v1** (paso 4), 2026-12-01. Rama `feat/pos-integrado` desde `origin/develop` `b2458e9f`.

Antecedente: el mismo problema se analizó para FRC Comercial en `frc-cicd/integracion-pos-api/`
(`01-plan.md` auditado, `02-resultados-laboratorio.md` con capturas reales de Bancard). Este plan
**reusa el protocolo y lo aprendido en el laboratorio**, pero el lugar de cada pieza es de Gourmet:
no hay filial, el que habla con el POS es el proceso principal del nodo que tiene la base
(standalone o server).

## 0 · Qué se resuelve y qué no

**Sí.** Desde el diálogo de cobro del PdV, con una forma de pago que usa máquina POS y una máquina
configurada con integración, Gourmet le manda el monto al POS, el cliente paga en el aparato y la
respuesta aprobada **crea sola la línea de pago** con los datos de la transacción (autorización,
referencia, tarjeta enmascarada, marca, cuotas). Sin que el cajero tipee el monto en el POS.

Operaciones (decisión de Gabriel 2026-12-01: **todas** las que expone la API):

| Operación | Dinelco (Feitian) | Bancard (Caja POS A2) |
| --- | --- | --- |
| Tarjeta contado | `/pos/venta/contado` + `/pos/descuento` | `/pos/venta-ux` + `/pos/descuento` |
| Tarjeta cuotas | `/pos/venta/cuotas` + `/pos/descuento` | `/pos/venta-ux` (`cuotas`,`plan`) + `/pos/descuento` |
| QR (selector en el POS) / QR crédito / QR SIP / QR PIX / QR Argentina | `/pos/venta/qr`, `qr-din`, `qr-sip`, `qr-pix` (`pixCpf`), `qr-arg` | `/pos/venta-qr` (**sin captura**, ver §8) |
| Billetera Personal / Claro | `/pos/billetera/personal` / `claro` (`celular`) | — |
| SPI | `/pos/spi/compra` (`alias`) | — |
| Canje de puntos / consulta | `/pos/puntos/canje` / `GET /pos/puntos/consulta` | — |
| Anulación por API | — (Bepsa: no hay API, es por el centro de atención) | `/pos/anulacion` + `/pos/consulta-anulacion` |
| Eco / probar conexión | `/pos/eco` | `/pos/eco` |

**No (y por qué):**
- **Adelanto de efectivo** (`/pos/adelanto`, `/pos/adelanto/qr`): el driver lo declara como
  capacidad, pero **no se ofrece en la caja**. No es un cobro de venta: el cajero entrega efectivo
  y la tarjeta se debita; contablemente es egreso de caja + ingreso al banco, y eso es una
  definición de negocio que nadie tomó. Queda en el backlog con la pregunta.
- **Promociones por BIN**: el paso 2 manda siempre el mismo monto del paso 1 (D5 del plan de
  Comercial).
- **Caja POS 3.0 de Bancard (nube)**: sin manual oficial. El contrato del driver deja el hueco
  (resultado `PENDIENTE` + `consultar`).
- **Facturación electrónica con datos de tarjeta**: proyecto aparte; este plan no la toca.

## 1 · Decisiones

| # | Decisión | Por qué | Quién |
| --- | --- | --- | --- |
| D1 | **Toda estructura es genérica por empresa.** Un POS nuevo con el mismo esquema de dos pasos es un **dialecto** (una tabla de rutas y nombres de campo); uno con otro esquema es un **driver** nuevo que reusa intento, lock, recuperación, UI y conciliación. Nada de `Dinelco`/`Bancard` fuera de sus dos archivos de dialecto | Pedido explícito: preparado para futuras integraciones | Gabriel 2026-12-01 |
| D2 | **El que habla con el POS es el nodo con la base** (standalone, o el server en modo cliente: el handler ya corre allá vía `/api/rpc`) | Mismo motivo que el filial en Comercial: el intento persiste y se recupera; un POS compartido por dos cajas tiene un solo lock; no hay CORS ni contenido mixto | derivado de la arquitectura |
| D3 | **El cobro es asíncrono:** `iniciar` persiste el intento y devuelve el `token` **en el acto**; el diálogo **consulta el estado cada 1 s** (`pos-cobro-estado`) | `/api/rpc` no tiene timeout del lado cliente pero un request de 5 min colgado (QR SIP) no sobrevive a un corte de WiFi del cliente; y los eventos push IPC no llegan a `mode=client`. Polling por RPC anda igual en los tres modos | propuesta |
| D4 | **Venta en USD/BRL → se cobra en Gs** con la cotización que ya usa el diálogo; la línea queda en Gs (la moneda de la cuenta de la máquina, como hoy hace `aplicarMonedaDeMaquinaPos`) | Los dos POS sólo cobran guaraníes | Gabriel 2026-12-01 |
| D5 | **Preselección por dispositivo** (`maquinas_pos.dispositivo_id`, opcional) **+ código de barras** pegado atrás de cada POS (`maquinas_pos.codigo_barra`, único): si el dispositivo no tiene POS predeterminado, o el cajero quiere otro, escanea la etiqueta con el lector | Pedido de Gabriel | Gabriel 2026-12-01 |
| D6 | **Una línea de pago nace del intento, no del cliente.** `createPagoDetalle` con `posIntentoId` toma monto, moneda y máquina **del intento aprobado**; el renderer no puede inventar un cobro con POS | `/api/rpc` es default-allow | propuesta |
| D7 | **Sin respuesta = no se cobra de otra forma.** Un intento `SIN_RESPUESTA` de la venta bloquea `finalizar` hasta resolverlo (consultar, o declarar sin cobro con permiso) | El POS pudo haber cobrado: cobrar en efectivo encima es cobrar dos veces | heredado de Comercial |
| D8 | **Un cobro aprobado sin línea de pago es un huérfano visible, nunca se pierde** (cierre de la app entre la aprobación y la línea, borrar la línea, cancelar la venta). Se vincula a una venta o se anula (API o «anulación solicitada»). **No bloquea el cierre de caja**, avisa | Un huérfano de Dinelco sólo se anula llamando a Bepsa: bloquear el cierre deja la caja abierta sin salida | heredado de Comercial (B-H3) |
| D9 | **El cotejo de identidad es tolerante:** si el POS informa `terminal`/`codigoComercio` distintos a los configurados, el cobro **se registra igual** con `revisar = true` y el motivo | El cliente ya pagó | heredado de Comercial (B-H5, Gabriel 2026-11-14) |
| D10 | **Integración apagada por defecto:** una máquina sin `integracion` se comporta exactamente como hoy | Cero cambio para los locales que no la usan | propuesta |

## 2 · Modelo genérico

### 2.1 Driver (`electron/services/pos-integrado/`)

```ts
// tipos.ts
export type OperacionPos =
  | 'TARJETA_CONTADO' | 'TARJETA_CUOTAS'
  | 'QR' | 'QR_CREDITO' | 'QR_DEBITO_SIP' | 'QR_PIX' | 'QR_ARGENTINA'
  | 'BILLETERA_PERSONAL' | 'BILLETERA_CLARO' | 'SPI' | 'PUNTOS_CANJE'
  | 'ADELANTO';                                  // capacidad declarada, no ofrecida (§0)
export type CapacidadPos = OperacionPos | 'ECO' | 'CONSULTA' | 'ANULACION' | 'PUNTOS_CONSULTA'
  | 'TERMINAL_EN_RESPUESTA';

export interface CampoDriver {           // la pantalla de la máquina se dibuja con esto
  clave: string; etiqueta: string; tipo: 'texto' | 'numero' | 'seleccion';
  requerido?: boolean; porDefecto?: any; opciones?: { valor: string; etiqueta: string }[];
  patron?: string; ayuda?: string; avanzado?: boolean;
  secreto?: boolean;                     // va al almacén seguro (keytar), nunca a la base
}

export interface DriverPos {
  id: string;                            // 'FEITIAN_DINELCO_V1', 'BANCARD_CAJAPOS_A2_V1'
  nombre: string; empresa: string;       // para la UI: «Dinelco (Bepsa) · API Feitian»
  puertoPorDefecto?: number;
  campos: CampoDriver[];                 // además de host/puerto, que son comunes
  capacidades: ReadonlySet<CapacidadPos>;
  topeMonto(op: OperacionPos): number;   // 12 dígitos Feitian, 9 Bancard/billeteras
  facturaNroDigitos: number;             // 13 (epoch ms) Feitian; 10 Bancard (lo probado en el lab)
  eco(d: DestinoPos, ctx: CtxDriver): Promise<ResultadoPos>;
  iniciar(d: DestinoPos, s: SolicitudPos, ctx: CtxDriver): Promise<ResultadoPos>;   // paso 1 o único
  continuar?(d: DestinoPos, i: IntentoVista, ctx: CtxDriver): Promise<ResultadoPos>; // paso 2
  consultar?(d: DestinoPos, i: IntentoVista, ctx: CtxDriver): Promise<ResultadoPos>; // tras SIN_RESPUESTA
  anular?(d: DestinoPos, i: IntentoVista, ctx: CtxDriver): Promise<ResultadoPos>;
}

export type TipoResultado = 'APROBADO' | 'RECHAZADO' | 'REQUIERE_PASO2' | 'PENDIENTE'
  | 'ERROR_ANTES_DE_ENVIAR' | 'SIN_RESPUESTA' | 'OCUPADO' | 'NO_ENCONTRADO';
export interface ResultadoPos {
  tipo: TipoResultado; mensaje?: string;
  bin?: string; nsu?: string;                       // REQUIERE_PASO2
  aprobacion?: DatosAprobacion;                     // APROBADO
  intercambios: IntercambioPos[];                   // request/response crudos para el log
}
export interface DatosAprobacion {
  codigoAutorizacion?: string; numeroReferencia?: string; panEnmascarado?: string;
  nombreTarjeta?: string; issuerId?: string; medio?: 'CREDITO' | 'DEBITO' | 'QR' | 'OTRO';
  marca?: string; cuotas?: number; monto?: number; terminal?: string; codigoComercio?: string;
  nombreCliente?: string; saldo?: number;
}
```

`CtxDriver` trae el cliente HTTP **inyectable** (`http.ts`, sobre `node:http`, sin dependencias):
distingue la fase en la que falló — `conexion` (el POS no recibió nada → `ERROR_ANTES_DE_ENVIAR`,
se puede reintentar) contra `enviado` (el body salió y no hubo respuesta → `SIN_RESPUESTA`, puede
haber cobrado). Es la distinción que el laboratorio (`pos-lab.mjs`) ya hace y la que evita cobrar
dos veces. Timeout de **conexión** del paso 2 = el de respuesta (lab Bancard #5: el POS tarda en
aceptar conexiones mientras procesa).

### 2.2 Una base, dos dialectos (`drivers/rest-dos-pasos.driver.ts`)

`crearDriverRestDosPasos(dialecto)` implementa el flujo y delega lo que cambia en un objeto
`DialectoRestDosPasos` (rutas por operación, cuerpo de cada operación, mapeo tolerante de la
respuesta, cómo se ve un rechazo, cómo se consulta). Dialectos: `dialectos/feitian-dinelco.ts`,
`dialectos/bancard-cajapos-a2.ts`. Registro: `drivers/index.ts` (array + `driverPorId`).

Lectura **tolerante por nombre** (los dos manuales dicen que ningún campo es obligatorio): `cuotas`
y `Cuota`; `bin`/`nsu` siempre string con ceros; números que vienen como string y viceversa;
`nombreTarjeta` con `trim`; JSON inválido → `SIN_RESPUESTA` con el cuerpo crudo guardado (no
`RECHAZADO`: no sabemos qué pasó).

Reglas sacadas del laboratorio Bancard (`02-resultados-laboratorio.md`):
- `400 «Ya existe una transaccion en proceso»` es **estado del aparato** (`OCUPADO`): en el paso 2
  se reintenta cada 1 s hasta ~30 s; en el paso 1 se informa «POS ocupado» sin crear cobro.
- Rechazo = 400 con `message` → `RECHAZADO` con ese mensaje. Para Dinelco además se acepta 200 con
  `mensajeDisplay` ≠ `APROBADA` (duda 2 de Bepsa, sin cerrar).
- `consultar()` de Bancard **no reenvía** (reenviar da «Peticion no corresponde al proceso»): usa
  `/pos/consulta-anulacion` y busca por monto + ventana horaria; si encuentra uno solo propone
  `APROBADO` **para confirmar por un humano**; si no, `NO_ENCONTRADO`. Dinelco reenvía el mismo
  body (respuesta de Bepsa; cuál de los dos pasos es la duda 1 → se reenvía el del último paso
  enviado y se documenta como no verificado).
- Sin `codigoAutorizacion` en una respuesta «aprobada» → se registra con `revisar = true`.

### 2.3 Máquina POS (cambios en `maquinas_pos`)

| Columna | Tipo | Nota |
| --- | --- | --- |
| `integracion` | varchar(40) null | id del driver; null = manual, como hoy (D10) |
| `host` | varchar(100) null | **IPv4 privada o hostname, sin esquema, puerto, `@` ni `/`** (validado en el handler: sin esto el ABM es un SSRF hacia cualquier host desde el server) |
| `puerto` | int null | null = el del driver |
| `config_json` | text null | valores de `campos` no secretos (timeouts, opciones del dialecto) |
| `codigo_terminal` | varchar(30) null | para el cotejo con lo que informa el POS |
| `codigo_comercio` | varchar(30) null | ídem |
| `dispositivo_id` | int null | preselección (D5). `createForeignKeyConstraints: false`, como `printerTicket` |
| `codigo_barra` | varchar(60) null, **índice único** | la etiqueta del dorso (D5). Se guarda en mayúsculas sin espacios |
| `permitir_manual_si_falla` | bool default true | si el eco falla, el cajero puede cargar la línea manual como hoy |

Secretos (si algún driver futuro los pide): `electron/utils/pos-secrets.util.ts`, keytar con
fallback, mismo patrón que `musica-secrets.util.ts`, clave `pos:<maquinaId>:<campo>`. Ningún driver
de este plan los usa; el contrato y el almacén quedan listos.

### 2.4 Intento de cobro (`pos_intentos_cobro`, entidad `PosIntentoCobro`)

| Columna | Tipo | Nota |
| --- | --- | --- |
| `id` | pk | |
| `token` | varchar(36) único | uuid; es lo que viaja al renderer (no el id secuencial) |
| `factura_nro` | varchar(20) **único** | lo que va al POS. Generado **monótono por reloj** (`max(ahora, último+1)` en los dígitos del driver), no por secuencia: tras un restore la secuencia retrocede y un `facturaNro` repetido puede hacer que Dinelco «recupere» un cobro viejo |
| `maquina_pos_id` | int | sin FK (como `acreditaciones_pos.venta_id`) |
| `lock_maquina_pos_id` | int null **único** | = `maquina_pos_id` mientras el intento no es terminal; null al terminar. Es el **lock por POS**, driver-agnóstico (SQLite y Postgres admiten varios NULL en un único) |
| `integracion` | varchar(40) | copia al crear |
| `operacion` | varchar(30) | `OperacionPos` |
| `estado` | varchar(30) | §2.5. Sin CHECK |
| `monto` | int | Gs enteros, lo que va al POS |
| `monto_origen`, `moneda_origen_id`, `cotizacion` | decimal/int/decimal null | si la venta era en otra moneda (D4) |
| `cuotas` | int null | |
| `parametros_json` | text null | celular / alias / pixCpf |
| `venta_id`, `caja_id`, `dispositivo_id`, `usuario_id` | int null | quién y desde dónde |
| `bin`, `nsu` | varchar(12) null | del paso 1 |
| `cuerpo_paso1`, `cuerpo_paso2` | text null | **el body exacto enviado**, para reenviarlo idéntico |
| `respuesta_cruda` | text null | última respuesta |
| `codigo_autorizacion`, `numero_referencia`, `pan_enmascarado`, `nombre_tarjeta`, `issuer_id`, `medio`, `marca`, `cuotas_informadas`, `monto_aprobado`, `terminal_informada`, `comercio_informado` | varchar/int null | normalizados |
| `mensaje` | varchar(255) null | lo que se le muestra al cajero |
| `revisar`, `motivo_revision` | bool, varchar(255) | D9 |
| `pago_detalle_id` | int null | se llena al crear la línea. **`APROBADO` + null = huérfano** |
| `iniciado_en`, `finalizado_en` | datetime null | |
| `resuelto_por_id`, `resolucion`, `observacion_resolucion` | int, varchar(30), varchar(255) null | `DESCARTADO`, `VINCULADO`, `ANULADO`, `ANULACION_SOLICITADA` |

`pos_intentos_cobro_log` (`PosIntentoCobroLog`): `intento_id`, `etapa` (`ECO`, `PASO1`, `PASO2`,
`CONSULTA`, `ANULACION`), `metodo`, `url`, `request`, `status`, `respuesta`, `fase`, `ms`. Cada
intercambio con el POS queda auditado. El PAN ya viene enmascarado por el POS; `nombreCliente` se
guarda sólo con la inicial (mismo criterio del laboratorio).

Toda transición es **compare-and-set** (`UPDATE … WHERE id = ? AND estado = ?`, con `affected`):
el ejecutor, la recuperación al arranque y un supervisor pueden querer mover el mismo intento. Un
`APROBADO` tardío sobre un intento ya `DESCARTADO` **no se pierde**: se guarda y el intento pasa a
`APROBADO` sin línea (= huérfano) con `revisar`.

### 2.5 Estados

```
CREADO → ENVIADO_PASO1 → ESPERANDO_PASO2 → ENVIADO_PASO2 → APROBADO ──(línea)──> (pago_detalle_id)
   │           │                                 │             │
   │           ├→ RECHAZADO / OCUPADO→ERROR       ├→ RECHAZADO   └→ ANULADO / ANULACION_SOLICITADA
   └→ ERROR    └→ SIN_RESPUESTA ←─────────────────┘
                     │ consultar / supervisor
                     └→ APROBADO | RECHAZADO | DESCARTADO
```

- Terminales (liberan el lock): `APROBADO`, `RECHAZADO`, `ERROR`, `CANCELADO`, `DESCARTADO`,
  `ANULADO`, `ANULACION_SOLICITADA`. **`SIN_RESPUESTA` retiene el lock**: el aparato puede seguir
  con ese cobro.
- `CANCELADO`: el cajero canceló en Gourmet **antes** de que salga el paso 1, o el POS informó la
  cancelación. Con el paso 1 en vuelo no hay endpoint de cancelar: la UI dice «Cancelá en el POS
  con la flecha atrás».
- Al arrancar el nodo, todo intento en `ENVIADO_*`/`ESPERANDO_PASO2`/`CREADO` viejo pasa a
  `SIN_RESPUESTA` (el que esperaba murió con el proceso).

## 3 · Flujo en el diálogo de cobro (`cobrar-venta-dialog`)

1. La forma de pago tiene máquinas (como hoy). **Preselección**: la máquina de esa forma con
   `dispositivoId = currentDeviceId`; si no hay, la regla de hoy (una sola → automática). Al lado
   del selector, **«Escanear POS»**: campo que recibe la lectura del lector de barras y elige la
   máquina por `codigo_barra` (handler `get-maquina-pos-por-codigo`); si la máquina no está
   vinculada a la forma elegida, error claro.
2. Si la máquina elegida tiene `integracion`, el botón de agregar la línea pasa a ser **«Cobrar en
   POS»** y abre `CobroPosDialogComponent` con el monto propuesto en Gs (D4: si la venta está en
   otra moneda, convierte con la cotización del diálogo y muestra los dos montos). El diálogo
   ofrece las operaciones que el driver declara (tarjeta contado/cuotas, QR…, billeteras con
   celular, SPI con alias, PIX con CPF).
3. Antes de iniciar, `eco`. Si falla y la máquina `permitirManualSiFalla`, se ofrece **«Cargar
   manual»** (la línea de hoy, sin intento).
4. `pos-cobro-iniciar` → token. Pantalla «Pasá la tarjeta en el POS» / «El cliente escanea el QR»
   con cuenta regresiva y estado en vivo (polling 1 s a `pos-cobro-estado`).
5. `APROBADO` → `createPagoDetalle({ posIntentoId, … })`. El handler (D6) valida el intento:
   `APROBADO`, sin `pago_detalle_id`, de la misma venta/caja, y **toma valor, moneda y máquina del
   intento**; escribe `intento.pago_detalle_id` en la misma transacción. **Idempotente**: el mismo
   intento sobre la misma venta devuelve la línea existente (reintento tras un error de red).
   `observacion` de la línea = resumen legible (marca, ****1234, aut., ref.).
6. `RECHAZADO` / `ERROR` / `OCUPADO` → mensaje del POS; reintentar (intento nuevo) u otra forma.
7. `SIN_RESPUESTA` → el diálogo no se cierra con un cobro distinto: **«Consultar resultado»** y,
   con permiso `POS_RESOLVER_COBROS`, **«Declarar sin cobro»** (observación obligatoria). Se puede
   minimizar, pero `finalizar` de la venta queda bloqueado (D7) — chequeo **en backend**
   (`updateVenta` → CONCLUIDA y `cobrar-venta-credito` rechazan con `POS_COBRO_SIN_RESOLVER`).
8. Al abrir el diálogo de cobro: si la venta tiene intentos `APROBADO` sin línea (se cerró la app
   entre 4 y 5), aviso **«Hay un cobro aprobado en el POS sin registrar»** con **«Registrar en esta
   venta»** (el mismo `createPagoDetalle` con `posIntentoId`).

Otros caminos que tocan líneas:
- `deletePagoDetalle` de una línea con intento: **permitido**, el intento vuelve a huérfano
  (`pago_detalle_id = null`) y aparece en la lista. Se borra la línea, no la plata cobrada.
- `updatePagoDetalle`: **rechaza** cambiar `valor`/`moneda`/`maquinaPosId` de una línea con intento.
- `duplicarDetalle`: la copia **no** lleva `posIntentoId` (es manual).
- Cancelar la venta (`venta-reversa.utils`): las líneas se desactivan como hoy y sus intentos
  quedan huérfanos → aparecen para anular.
- `AcreditacionPos` (`registrarAcreditaciones`): para líneas con intento manda `medio`, `marca` y
  `cuotas` que informó el POS (hoy van vacíos).
- Cobro rápido F2: no cambia (usa la forma principal, sin máquina).

## 4 · Pantallas

- **Máquina POS (ABM existente)**: sección **Integración** — integración (Manual / lista de
  drivers), host, puerto, código de terminal, código de comercio, dispositivo predeterminado,
  código de barras, «permitir carga manual si falla», campos del driver (los `avanzado` plegados) y
  **«Probar conexión»** (eco). Se dibuja desde `campos`, sin `if (dinelco)`.
- **Cobro con POS** (`CobroPosDialogComponent`, `shared/components/cobro-pos-dialog/`).
- **Cobros con POS** (nueva, Financiero → Bancos): lista de intentos con filtros (fecha, máquina,
  estado, «sólo huérfanos», «sólo a revisar») y acciones por fila en `mat-menu`: ver detalle (con
  log), consultar, declarar sin cobro, vincular a una venta, anular por API (si el driver puede),
  registrar «anulación solicitada» (manual). Hoja en `MENU_TREE` con `BANCOS_VER`.
- **Cierre de caja**: si la caja tiene huérfanos o `SIN_RESPUESTA`, aviso (no bloqueo, D8).

## 5 · Handlers (`electron/handlers/pos-integrado.handler.ts`)

| Canal | Permiso | Qué hace |
| --- | --- | --- |
| `pos-drivers-list` | — | drivers con nombre, empresa, campos y capacidades |
| `pos-probar-conexion` | `BANCOS_GESTIONAR` o `VENTAS_COBRAR` | eco a una máquina (o a host/puerto/driver sin guardar, para el ABM) |
| `get-maquina-pos-por-codigo` | — | máquina activa por `codigo_barra` |
| `pos-cobro-iniciar` | `VENTAS_COBRAR` | valida máquina/driver/capacidad/tope/caja abierta/terminal, crea intento + lock, dispara la ejecución y devuelve `{token}` |
| `pos-cobro-estado` | `VENTAS_COBRAR` | vista del intento por token (sin `respuesta_cruda`) |
| `pos-cobro-cancelar` | `VENTAS_COBRAR` | sólo si todavía `CREADO` |
| `pos-cobro-consultar` | `VENTAS_COBRAR` | `driver.consultar` sobre un `SIN_RESPUESTA` |
| `pos-cobro-descartar` | `POS_RESOLVER_COBROS` | `SIN_RESPUESTA` → `DESCARTADO` con observación |
| `pos-cobros-list`, `pos-cobro-detalle` | `BANCOS_VER` | pantalla de cobros (detalle incluye el log) |
| `pos-cobros-pendientes-venta` | `VENTAS_COBRAR` | huérfanos y sin-respuesta de una venta |
| `pos-cobros-pendientes-caja` | `VENTAS_COBRAR` | ídem por caja (cierre) |
| `pos-cobro-vincular` | `POS_RESOLVER_COBROS` | huérfano → línea en una venta (delegando en la misma función de `createPagoDetalle`) |
| `pos-cobro-anular` | `POS_ANULAR_COBROS` | driver con `ANULACION`; sólo huérfanos (sin línea activa) |
| `pos-cobro-anulacion-solicitada` | `POS_ANULAR_COBROS` | registro manual (Dinelco), con observación |

Permisos nuevos en `SEED_PERMISOS`: `POS_RESOLVER_COBROS`, `POS_ANULAR_COBROS` (módulo BANCOS).
`create/update-maquina-pos` siguen con `BANCOS_GESTIONAR` y validan los campos nuevos.

El ejecutor (`cobro-pos.service.ts`) corre **sin await** dentro del proceso: el handler devuelve y
el trabajo sigue. Recuperación al arranque en `main.ts` (sólo `mode !== 'client'`), junto a
`startMotorFuncionesTareas`.

## 6 · Simulador

`scripts/pos-simulador.ts` (`npm run pos:simulador -- --dialecto feitian|bancard --puerto N`):
servidor HTTP que habla los dos dialectos con escenarios controlables (aprobado, rechazo 400,
rechazo 200, ocupado, demora, cortar la conexión tras el body, JSON roto, campos faltantes,
`Cuota`). Lo usan los tests **y** sirve para probar la UI a mano sin el aparato (la máquina se
configura con `host = 127.0.0.1`). Las respuestas de Bancard copian las capturas reales del
laboratorio; las de Dinelco, el manual 1.0.6 corregido (sin captura todavía).

## 7 · Migración

`<epoch-ms>-PosIntegrado.ts`, driver-aware, aditiva, `IF NOT EXISTS`:
- `maquinas_pos`: 9 columnas nullable/con default + índice único de `codigo_barra`.
- `pagos_detalles.pos_intento_id` int null.
- `pos_intentos_cobro` + índices únicos (`token`, `factura_nro`, `lock_maquina_pos_id`) + índices
  por `venta_id`, `caja_id`, `estado`.
- `pos_intentos_cobro_log` + índice por `intento_id`.
- `down` simétrico. Probada up/down/up en SQLite y Postgres.

## 8 · Fases (un solo PR, commit+push por fase)

| Fase | Contenido | Tests |
| --- | --- | --- |
| F1 | Entidades, migración, enums, `database.config` | `test:pos-integrado-migracion` (up/down/up, SQLite; Postgres con `POS_PG`) |
| F2 | Contrato, cliente HTTP con fases, base dos pasos, dialectos Feitian y Bancard, registro, simulador | `test:pos-drivers` contra el simulador: todos los escenarios de §6 por dialecto y operación, `ERROR_ANTES_DE_ENVIAR` vs `SIN_RESPUESTA`, ocupado con reintento, tolerancia de campos, tope de monto |
| F3 | `cobro-pos.service` (intento, lock, CAS, ejecutor, consultar, descartar, recuperación, facturaNro), handlers, permisos, integración con `createPagoDetalle`/`deletePagoDetalle`/`updatePagoDetalle`/`updateVenta`/`cobrar-venta-credito`, ABM con campos nuevos y validación de host | `test:pos-integrado` (handlers con SQLite + simulador): lock entre dos cajas, CAS (aprobado tardío → huérfano), recuperación al arranque, facturaNro monótono con reloj atrasado, `createPagoDetalle` con intento ajeno/usado/de otra venta/no aprobado → rechazo, idempotencia, valor tomado del intento aunque el cliente mande otro, borrar línea → huérfano, `finalizar` bloqueado con `SIN_RESPUESTA`, permisos (sin `POS_RESOLVER_COBROS` no descarta), host inválido rechazado, `update-maquina-pos` sin los campos nuevos no los borra |
| F4 | UI: ABM, `CobroPosDialog`, rama en `cobrar-venta-dialog` (preselección, escaneo, cobrar en POS, avisos), pantalla «Cobros con POS», aviso en el cierre, menú | `npm run check`; verificación en Chrome contra el simulador |
| F5 | Docs: manual de pruebas `docs/testing/TESTING-CHECKLIST-POS-INTEGRADO.md`, dominio `financiero-bancos-pos.md`, índices, backlog (adelanto, comprobante con datos de tarjeta, F0 Dinelco pendiente) | — |

## 9 · Riesgos

| Riesgo | Mitigación |
| --- | --- |
| Cobro doble por respuesta perdida | `SIN_RESPUESTA` bloquea finalizar; consultar antes de reintentar; lock por POS |
| Aprobado sin línea | `pago_detalle_id`, aviso al reabrir el cobro, lista de huérfanos, aviso en el cierre |
| `facturaNro` repetido tras restore | por reloj + único |
| El renderer inventa una línea «con POS» | valor/moneda/máquina desde el intento (D6) |
| SSRF por `host` | validación IPv4 privada / hostname simple |
| **Dinelco sin capturas reales**: el dialecto sale del manual, que tiene ejemplos rotos | lectura tolerante; simulador marcado «según manual»; F0 con el aparato antes de habilitar en un local; el manual de pruebas lo dice |
| QR de Bancard sin manual a mano ni captura | se implementa con lo del laboratorio; capacidad declarada pero marcada no verificada |
| Ejecutor en memoria muere con la app | recuperación al arranque → `SIN_RESPUESTA` |
| Cliente en otra PC pierde la red mientras espera | polling: al volver, el estado está en el server |

## 10 · Qué queda sin verificar

| Qué | Cómo |
| --- | --- |
| Todo el dialecto Dinelco contra el aparato (F20 en LTE, sin LAN) | F0 cuando Bepsa lo deje en la red |
| Aprobación real en Bancard (las tarjetas de prueba no aprobaban) | lab con las tarjetas nuevas |
| Qué body reenviar en Dinelco para recuperar | duda 1 de Bepsa |

## 11 · Auditoría del plan (paso 5, 2026-12-01)

Dos auditores sin verse (A = alcance y convenciones, B = correctitud y riesgo), sobre `develop`
`b2458e9f`. No se contradijeron. **Todo lo de abajo reemplaza lo que diga el cuerpo del plan.**

| Hallazgo | Sev. | Qué se hace |
| --- | --- | --- |
| B1 «misma transacción» es falso en SQLite: `enTransaccionSiPostgres` no abre transacción en SQLite (`tx.utils.ts:36-44`) → crash entre línea e intento = segunda línea al «registrar en esta venta» | alta | **Índice único en `pagos_detalles.pos_intento_id`** (una línea por intento, en la base, ambos drivers). Orden: CAS de reclamo en el intento (`pago_detalle_id = 0 WHERE pago_detalle_id IS NULL AND estado='APROBADO'`) → línea → `pago_detalle_id = línea.id`. Un reclamo `0` sin línea (crash) se repara al leer: si existe la línea con ese `pos_intento_id` se completa, si no vuelve a null. Al borrar/desactivar una línea se le pone `pos_intento_id = null` (así el único no bloquea re-vincular). Test: reclamo sin línea → reparación; doble `createPagoDetalle` concurrente → una línea |
| B2 el bloqueo D7 tiene que ser incondicional y cubrir todos los caminos a CONCLUIDA | alta | `assertSinCobrosPosPendientes(ds, ventaId)` **sin flag**, en `updateVenta` (ABIERTA→CONCLUIDA), el cierre de mesa (`ventas.handler.ts` ~943), `cobrar-venta-credito` (`cuentas-por-cobrar.handler.ts` ~1203) y `createVenta` si nace CONCLUIDA. Además: con un `SIN_RESPUESTA` en la venta, `pos-cobro-iniciar` y `createPagoDetalle` (cualquier línea) de esa venta se rechazan con `POS_COBRO_SIN_RESOLVER` |
| B3 APROBADO tardío tras DESCARTADO: el lock ya se liberó | alta | (a) El ejecutor graba un APROBADO con CAS desde **no terminal o `DESCARTADO`**; desde `DESCARTADO` queda `APROBADO` sin línea + `revisar` (huérfano visible). (b) `pos-cobro-descartar` primero hace **eco**: si el POS responde libre, descarta; si no responde u está ocupado, sólo con `forzar: true` (mismo permiso, observación obligatoria). Test incluido |
| B4 `affected` fiable sólo con `repo.update`/QueryBuilder; violación de único distinta por driver | media | regla: transiciones sólo con `update()` + `affected` (precedente `disciplina.handler.ts:365`); `esViolacionUnica(e)` reconoce `23505` y `SQLITE_CONSTRAINT`; el test de servicio corre también en Postgres (`POS_PG`), y se corre local contra el Postgres del iMac antes del PR |
| B5 ejecutor sin await | media | `.catch` final que lleva el intento a `SIN_RESPUESTA` si había enviado algo (o `ERROR` si no); recibe `usuarioId` por parámetro, no llama a `ensurePermission`; tope de tiempo total por paso; al arrancar: `ENVIADO_PASO2` y pasos únicos enviados → `SIN_RESPUESTA`; `ENVIADO_PASO1` de un dos-pasos → `SIN_COBRO` (el protocolo autoriza en el paso 2: sin paso 2 no hay cobro) |
| B6 `facturaNro` simultáneos chocan | media | reintento del INSERT ante violación del único, sumando 1. Por reloj alcanza tras un restore (sólo se repetiría si el reloj retrocede) |
| B7 / A4 canales abiertos y SSRF | media | `pos-drivers-list` y `get-maquina-pos-por-codigo` con `VENTAS_COBRAR` o `BANCOS_VER`; `pos-probar-conexion` con host sin guardar sólo `BANCOS_GESTIONAR`; validación de host **también al enviar** (resolviendo el nombre y revalidando la IP); se rechaza loopback, link-local `169.254/16`, `0.0.0.0` y multicast. Loopback se permite sólo con la app sin empaquetar o `FRC_POS_PERMITIR_LOOPBACK=1` (simulador). `pos-cobro-estado` nunca devuelve `respuesta_cruda` |
| B8 / tests con mutaciones que pasan | media | se suman: usuario sin permiso contra cada canal mutante; dos ejecuciones concurrentes del mismo intento (`Promise.all`); bloqueo en los tres caminos a CONCLUIDA; reclamo sin línea; dos intentos en el mismo segundo (Bancard); host loopback/metadatos rechazado; idempotencia por `pago.id` |
| B9 decimal y fechas | baja | `monto_origen`/`cotizacion` `decimal(18,6)` + `Number()` al leer; fechas `datetime` explícito, comparaciones en JS |
| B10 cancelar venta con cobros POS | baja | el diálogo de cancelar avisa que quedan cobros para anular |
| A1 `create/update-maquina-pos` hacen `{...data}` | alta | **lista blanca** de campos; en update, ausente = no se toca; validan host, puerto, integración (contra el registro), código de barras (mayúsculas sin espacios, único) |
| A2 `createPagoDetalle` acepta `maquinaPosId` sin intento | alta | si la máquina tiene `integracion`, la línea exige `posIntentoId`, o `cargaManualPos: true` sólo si la máquina tiene `permitirManualSiFalla` (queda marcada en `observacion`). `updatePagoDetalle` con intento: no se cambian valor/moneda/máquina/medio |
| A3 `medio` del POS vs `MedioPos` (QR/DEBITO/CREDITO) | alta | el catálogo de operaciones trae el `MedioPos` de acreditación: tarjetas → el que diga el issuer, si no el que eligió el cajero; QR*, billeteras y SPI → `QR`; canje de puntos → `CREDITO` (**a confirmar con Bepsa**, queda en el backlog) |
| A5 genericidad: operaciones como unión cerrada | alta | `OperacionPos` pasa a **catálogo de datos** (`catalogo-operaciones.ts`: código, etiqueta, medio de acreditación, parámetro que pide, si es cobro). Un proveedor con otra operación agrega una fila; los drivers declaran qué códigos soportan. `facturaNroDigitos` queda en el driver (es del aparato, no de la empresa) |
| A6 getters en templates | media | lo nuevo con propiedades precomputadas; no se copian los getters existentes del diálogo |
| A7 de dónde sale el dispositivo actual; dos predeterminados | media | `window.api.getDeviceId()` (como el PdV); si hay varios predeterminados para el dispositivo dentro de la forma, gana el primero por nombre |
| A8 lector de barras | media | botón «Escanear POS» despliega un campo con foco; resuelve **con Enter** (el lector lo manda), sin filtrar al tipear |
| A9 almacén de secretos sin uso ni test | media | **sale de este PR**: se quita `secreto` del contrato y queda en el backlog para el primer driver que lo necesite |
| A10 4 capas, mayúsculas, registro de entidades | media | entidades en `getEntitiesList()`; métodos en `preload.ts`, `repository.service.ts` y sus dos implementaciones; `marca`, `nombre_tarjeta`, observaciones en mayúsculas; crudo y log sin tocar |
| A11 permisos sin rol | baja | `POS_RESOLVER_COBROS` y `POS_ANULAR_COBROS` al seed de ADMINISTRADOR y GERENTE; hoja del menú con `keywords`; adelanto al backlog con la pregunta de negocio |
