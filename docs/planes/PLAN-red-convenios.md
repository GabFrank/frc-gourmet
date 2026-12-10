# PLAN — Red de convenios entre empresas en Gourmet (#381)

Contraparte: FRC Comercial (Bodega, Farmacia), issue #746 de franco-system-backend-servidor, PRs #751→#759
(sin mergear, red apagada). Contrato del cierre: `docs/convenios/contrato-lote.md` (PR #759 de Comercial).

## 1. Problema
Funcionarios de Bodega, Farmacia y Don Franco compran a crédito en las otras empresas. Hoy cada fin de mes se
piden PDFs a mano y se cargan descuentos a mano en la liquidación. En Gourmet (Don Franco, 08/12):
- Convenio 1 «Funcionarios Bodega» 167 clientes (≈ ₲ 7,8 M), convenio 2 «Funcionarios Farmacia» 36 (≈ ₲ 0,8 M).
- Don Franco es **acreedora** (vende a funcionarios de Bodega y Farmacia) y **empleadora** (6 funcionarios suyos
  compran a crédito en Farmacia).
- No hay forma de dejar el total como deuda con la empresa: `CobroConsolidado` solo cobra por caja mayor o banco.
- `CuentaPorCobrar.cliente_id` es NOT NULL (persona), `CuentaPorPagar` solo proveedor o funcionario.
- No hay clave técnica para que otro sistema llame a Gourmet: `/api/rpc` exige JWT de usuario y permite todo
  salvo una lista negra. No hay bandeja de salida.

Prerrequisito #322 (CPC cancelada cancela sus cuotas, resúmenes ignoran CPC canceladas): **ya en develop** (PR #346).

## 2. Decisiones de diseño
1. **Mismo contrato que Comercial, sin variantes.** Gourmet implementa los mensajes que ya implementa Comercial
   (F1 transporte, F2a deuda, F2b pagos, F2c compensación, F3 alta/baja, F4 lote). El sobre, la ruta del receptor,
   la autenticación y los campos de cada mensaje (resumidos en 4 y 5b, recibidos de Comercial el 09/12) quedan
   escritos en `docs/convenios/contrato-red.md` de Gourmet como primer commit de G1.
2. **Empresa par como entidad, contraparte vía cliente/proveedor existentes.** Nueva `empresa_par`
   (ruc, nombre, url_receptor, clave técnica por referencia, `cliente_id` y `proveedor_id` de la empresa en
   Gourmet, `convenio_id` de sus funcionarios, día de corte, `inicio_red`, activo). La deuda con la empresa vive
   en CxC (cliente = la empresa) y CxP (proveedor = la empresa). **No** se vuelve nullable `cliente_id` ni
   `fecha_vencimiento`: menos superficie de cambio en consultas viejas.
   - Nuevos tipos: CxC `DEUDA_EMPRESA`, CxP `DEUDA_EMPRESA`. Sin vencimiento acordado: una cuota con
     `fecha_vencimiento` = fecha de aplicación, y los resúmenes de vencidas/«este mes» excluyen ese tipo.
   - Estas CxC/CxP no se cobran ni pagan desde las pantallas comunes: solo por el flujo de la red (G2b).
   - La CxC de la empresa no toca `saldo_actual`/límite de crédito del cliente-empresa (no es venta a crédito).
3. **`deuda_empresa` bilateral**: uuid compartido, tipo PRESTAMO | SALDO_INICIAL | CONVENIO, estados
   PROPUESTO → CONFIRMADO → APLICADO (+ ANULADO), moneda cualquiera, monto entero en PYG / 2 decimales en USD,
   vencimiento, cuotas e interés opcionales (interés 0). Al APLICAR genera la CxC o la CxP local.
4. **Receptor propio, no `/api/rpc`**, compatible con el transporte de Comercial (F1, #752): Comercial llama
   `POST <urlApi>/graphql` (solo https) con cabecera `X-Convenio-Token: frc_cv_…` y la mutation
   `convenioRecibir(uuid, tipo, payload: String)` (payload = JSON serializado); lecturas `convenioPing`,
   `convenioLoteEstado(uuids)`, `convenioEstadoFuncionarios(idsRemotos)`. Gourmet no tiene GraphQL: se agrega una
   ruta `POST /graphql` **mínima** que reconoce solo esas 4 operaciones (parseo con `graphql` de npm, sin esquema
   general) y responde con la forma GraphQL `{data}` / `{errors:[{message}]}`. Respuestas: `"OK"`, `"DUPLICADO"`,
   error reintentable, o error con `PERMANENTE: ` en el mensaje. Antes de programar G1 se lee el emisor de
   Comercial (`BandejaSalidaService.java`) para copiar exacto el documento GraphQL y las variables que manda.
   Clave: token opaco; cada lado emite la clave con la que lo llama el otro y guarda solo su SHA-256; varias
   vigentes para rotar sin corte; comparación en tiempo constante. Con la red apagada se rechaza siempre.
   Lista blanca de operaciones, límite de tamaño y rate limit. Corre como un usuario de sistema «Red de convenios»
   inactivo y sin roles (patrón `SISTEMA_ONLINE` de #357). Nada del receptor llama handlers genéricos.
5. **Bandeja de salida** `red_envio` (uuid, empresa_par, tipo, payload, estado PENDIENTE/ENVIADO/ERROR,
   intentos, próximo intento, último error) y bandeja de entrada `red_recibido` (uuid UNIQUE, registrado en la
   misma transacción que el efecto → `DUPLICADO`). Worker `setInterval` como el de acreditaciones con los mismos
   tiempos que Comercial: 60, 120, 240 s… hasta 1 h, máximo 20 intentos, 2 s para conectar y 5 s de respuesta;
   reenvío con el mismo uuid; error PERMANENTE → ERROR sin reintento y aviso en la bandeja. El mensaje se inserta en
   la misma transacción que el cambio de negocio.
5b. **Catálogo de mensajes (versión de contrato "1")**, copiado de Comercial:
   - F2a `DEUDA_PROPUESTA` (uuid, tipo SALDO_INICIAL/PRESTAMO, rucAcreedora, rucDeudora, monedaIso, monto,
     fechaDocumento, fechaVencimiento, cuotas, interes, concepto, hash — `DeudaHash.java`); `DEUDA_CONFIRMADA`,
     `_RECHAZADA`, `_ANULACION_PEDIDA`, `_ANULADA`, `_REVERSION_PEDIDA` (uuid, hash, motivo).
   - F2b `MOV_INFORMADO` (uuid, deuda, tipo DESEMBOLSO/PAGO/DEVOLUCION, monto, hash, monedaSalida?, montoSalida?,
     devuelve?), `MOV_CONCILIADO`, `MOV_ANULADO`, `MOV_DIFERENCIA` (+motivo), `MOV_ANULACION_PEDIDA`.
     Hash `uuid|deudaUuid|tipo|monto(escala 2)|devuelve`, uuid en minúscula.
   - F2c `COMP_PROPUESTA` (uuid, rucProponente, rucArbitra, monedaIso, monto, items[{deuda, monto}], hash),
     `COMP_CONFIRMADA`, `_RECHAZADA`, `_RETIRADA`, `_ANULACION_PEDIDA`, `_ANULADA`, `_ANULACION_RECHAZADA`,
     `COMP_RETIRO_PEDIDO`. Hash `uuid|rucProp|rucArb|iso|monto(esc.2)|` + ítems `deuda:monto` ordenados unidos con `;`.
   - F3 `FUNC_ALTA` (idRemoto, tipoDoc, documento, documentoCanonico?, nombre, version, fechaIngreso),
     `FUNC_BAJA` (idRemoto, version, fechaEgreso). `version` creciente: se descartan las viejas. Documento canónico
     como `DocumentoCanonico.java`: CI solo dígitos sin ceros a la izquierda; RUC `numero-DV` (sin DV = inválido);
     otro sin espacios ni puntos y en mayúsculas.
   - F4 `LOTE_*` según `contrato-lote.md`.
   Los hash de deuda, movimiento y compensación también llevan vectores dorados generados con el código de Comercial.
6. **Interruptor general** `red_convenios.habilitada` (por defecto apagado) y por empresa par. Apagado: no hay
   worker, el receptor responde 404 y no aparece el menú. Así se mergea sin cambiar nada en Don Franco.
7. **Sucursal**: Gourmet es de una sucursal. En los ítems del lote, `sucursalId` y `cuotaSucursalId` = null
   (confirmado por Comercial: vacío en el hash, null al leer). `cuotaId` = id de `cuentas_por_cobrar_cuotas`
   (PK, único). `fechaVenta` = fecha y hora de creación de la venta a crédito (`venta.created_at`, hora local de
   Asunción); null en AJUSTE y ARRASTRE.
8. **Hash v1 compatible con Java**: `LocalDateTime.toString()` (omite segundos en :00, recorta fracciones a
   3/6/9 dígitos) y `BigDecimal.toPlainString()` en escala 0, nombre trim+NFC (espacios internos se conservan),
   monedaIso en mayúscula. Formateador propio probado con los **vectores dorados** de Comercial (generador en su
   estación, `Vec.java`): A `eedcd386…dfac19` (segundos en :00 y con segundos, nombre con espacios), B
   `fe84efe2…8deacec` (fracción .123, nulos, AJUSTE, «pyg» en minúscula), C `defc7167…304e5888` (lote sin ítems).
   El test compara el hash completo de 64 caracteres.

## 3. Fases en Gourmet (alineadas con Comercial)
Cada fase en su rama y su PR, apilados como en Comercial; se mergean juntos al final en orden (a confirmar con
Gabriel, como hizo con Comercial). Todo apagado.

- **G1 — Base**: `empresa_par`, clave técnica, receptor, `red_envio`/`red_recibido`, worker, interruptor,
  usuario de sistema, permisos `RED_CONVENIOS_ADMIN` y `RED_CONVENIOS_TESORERIA`. Pantalla mínima: empresas par y
  bandeja (pendientes, errores, reintentar).
- **G2a — Deuda entre empresas**: `deuda_empresa`, mensajes DEUDA_* (proponer, confirmar, rechazar, anular),
  aplicar → CxC/CxP `DEUDA_EMPRESA`. Carga de SALDO_INICIAL (las 4 CxP de bebidas a Bodega ₲ 10,4 M pasan a
  convenio solo con OK de las administraciones; sin tocar datos hasta entonces).
- **G2b — Pagos**: desembolso de préstamo (egreso/ingreso por caja mayor o banco), pago parcial o total de
  la CxP con el pago consolidado (`CPP_CUOTA`) y cobro de la CxC por caja mayor/banco, confirmación del receptor,
  diferencia con motivo y tope (1 % o ₲ 50.000, el menor), anulación y devolución. Mismos estados que Comercial.
- **G2c — Compensación** CxC ↔ CxP bilateral (uuid compartido), bloqueo de las deudas en curso, rechazar,
  retirar, anular de común acuerdo. Solo `RED_CONVENIOS_ADMIN`.
- **G3 — Alta/baja**: `convenio_vinculo` (empresa_par, tipo_doc, documento canónico, id remoto, cliente_id,
  estado). Entrante ALTA: busca Persona por documento canónico; 0 → crea Persona+Cliente en el convenio de esa
  empresa con crédito y límite por defecto del par; 1 → vincula; >1 o CI de relleno → «para revisar a mano».
  BAJA: crédito apagado y límite 0 (no borra, no toca deuda). Saliente: alta/egreso de un `Funcionario` de Don
  Franco con convenio → ALTA/BAJA a cada par.
- **G4 — Cierre mensual por lote** (contrato-lote.md):
  - **Gourmet acreedora**: arma el lote por par con `inicio ≤ fecha de venta < corte` (fecha de venta =
    `venta.created_at`), una línea por cuota abierta de CPC
    CREDITO_VENTA de clientes del convenio vinculados; propone, recibe OBSERVADO/CONFIRMADO, revalida al aplicar
    (cuota sin cobro, remanente ≥ monto) y aplica con un **cobro consolidado de fuente nueva
    `CUENTA_EMPRESA`**: cobra las cuotas (MovimientoCliente PAGO) sin mover caja y genera la deuda CONVENIO
    (uuid v3 de `convenio-lote-deuda:<lote>:<version>`). Total ≤ 0 → ARRASTRE.
  - **Gourmet empleadora**: recibe LOTE_PROPUESTO, verifica hash y total, pantalla de revisión RRHH
    (confirmar u observar ítems), y al confirmar cada ítem entra en la liquidación del funcionario como concepto
    nuevo `CONSUMO_CONVENIO` (no CPC local). La deuda CONVENIO se confirma sola si coincide con el lote.
  - Anulación de lote APLICADO según el contrato (rechazada si hay pagos, compensaciones o liquidación no anulada).
  - Los primeros 1–2 meses en paralelo con el PDF de siempre para comparar.

## 4. Archivos (estimado)
- Entidades nuevas en `src/app/database/entities/red/` (empresa-par, red-envio, red-recibido, deuda-empresa,
  convenio-vinculo, convenio-lote, convenio-lote-item, compensacion-empresa) y enums nuevos en CxC/CxP/cobro
  consolidado/liquidación.
- Migraciones aditivas por fase (SQLite y Postgres, up/down), registradas en `database.config.ts`.
- `electron/server/red-routes.ts` (receptor), `electron/services/red/` (outbox, worker, hash, contrato),
  `electron/handlers/red-*.handler.ts` (UI), cambios puntuales en `cuentas-por-cobrar.handler.ts`
  (resúmenes excluyen DEUDA_EMPRESA), `cobro-consolidado` (fuente CUENTA_EMPRESA), `liquidacion-sueldo.handler.ts`
  (CONSUMO_CONVENIO).
- Angular: módulo «Red de convenios» (empresas par, bandeja, deudas, vínculos para revisar, lotes, revisión RRHH).

## 5. Pruebas
- Por fase, suite e2e SQLite (patrón `_electron-mock`) + Postgres donde haya locks (`test:locks-pg`):
  idempotencia (reenvío → DUPLICADO), concurrencia (dos confirmaciones a la vez), corte de red (reintento),
  versión vieja ignorada, anulaciones.
- **Contrato**: vectores dorados del hash y mensajes de ejemplo generados por los tests de Comercial; y antes de
  prender el par con Don Franco, el ciclo completo contra una instancia de FRC Comercial (ciclo completo,
  observación v2, confirmación vieja, anulación aceptada y rechazada, total ≤ 0). Se intenta levantar Comercial en la
  estación (Java 17 + Maven ya están); si no se puede, se hace contra el servidor de prueba de Comercial.
- **Cobro real**: G4 toca cuotas de ventas a crédito. Antes del merge: en la copia de Don Franco (donfranco_copia),
  vender a crédito en el PdV, cerrar el lote, aplicar, y verificar que la venta, la cuota, el saldo del cliente y el
  cierre de caja quedan bien; y que vender y cobrar al contado sigue igual. G2b: pagar con caja mayor y banco.
- Liquidación: liquidación de un funcionario con ítem CONSUMO_CONVENIO, pagarla y revertirla.
- UI en modo oscuro sobre la copia, con capturas al propietario.
- build, check, test:all (3 en paralelo): sin fallas nuevas sobre la línea base de develop.

## 6. Riesgos y mitigación
- **Doble cobro o doble descuento** (manual + red): el interruptor por par se prende recién cuando se deja de
  hacer a mano; el primer mes en paralelo solo compara, no descuenta dos veces (la liquidación toma CONSUMO_CONVENIO
  solo si el par está en modo «descontar»).
- **Servidor de Don Franco caído** (ya pasó, error 530): la bandeja reintenta; nada se pierde ni se duplica.
- **Clave técnica filtrada**: guardada hasheada, rotación por par, lista blanca, sin acceso a `/api/rpc`.
- **Personas mal cruzadas** (CI de relleno, duplicados): solo documento canónico; ambiguos a revisión; fase 0 de
  limpieza antes de prender.
- **Hash distinto entre Java y TS**: vectores dorados obligatorios en los tests.
- **Zona horaria de `created_at`**: en Postgres de Don Franco puede guardarse sin zona o en UTC según el driver.
  Se verifica en la copia de Don Franco y el formateador convierte siempre a hora de Asunción; test con una venta
  de las 23:30 del último día del mes (debe caer en el mes correcto).
- **Gourmet sin GraphQL**: la ruta `/graphql` mínima solo acepta las 4 operaciones; cualquier otra → error. Test de
  que no expone nada más y de que sin token o con la red apagada responde error.
- **Consultas viejas que suman CxC/CxP**: los tipos DEUDA_EMPRESA se excluyen explícitamente; test de regresión de
  resúmenes de caja mayor, saldo de cliente y reportes de CxP.

## 7. Vuelta atrás
- Apagar el interruptor (sin redeploy): se detiene el worker y el receptor.
- Migraciones aditivas con `down`; probado up/down/up en SQLite y Postgres.
- Sin cambios a datos existentes en las migraciones. La carga de saldos iniciales y la limpieza de fase 0 son
  aparte, con backup y OK de Gabriel.

## 7b. Observaciones de la auditoría del plan (09/12, aprobada) y cómo se resuelven
1. **Revertir lo ya operado** (no lo cubre el `down`): anular un lote APLICADO en Gourmet anula el cobro consolidado
   CUENTA_EMPRESA (reabre las cuotas, anula los MovimientoCliente PAGO con `anulado=true` y repone el saldo del
   cliente) y anula la CxC/deuda CONVENIO. Si algún ítem ya está en una liquidación no anulada, se rechaza y se corrige
   con AJUSTE en el lote siguiente (como el contrato). Con el interruptor apagado los mensajes en vuelo quedan
   PENDIENTE en la bandeja y salen al volver a prender; si las dos empresas quedan desparejas, se reconcilia con
   `convenioLoteEstado`. Test de cada camino.
2. **Datos**: las migraciones no tocan datos existentes; la operación sí (cobrar cuotas, altas, bajas). Eso se
   revierte por anulación (punto 1) y por la bandeja de revisión, no por `down`.
3. **ALTA entrante sin coincidencia**: no se habilita crédito sola. Queda «pendiente de aprobar» con límite 0;
   un usuario con `RED_CONVENIOS_ADMIN` la aprueba y fija el límite. Tope de altas automáticas por día y aviso.
4. **Escalas y contrato**: lote en PYG escala 0; deuda, movimiento y compensación con escala 2 (como Comercial),
   así no se truncan monedas extranjeras. G2a/G2b/G2c no se programan sin sus vectores dorados ni el documento
   GraphQL exacto; el contrato queda congelado en versión "1" y los tests dorados detectan cualquier cambio de
   Comercial antes del merge de ellos.
5. **Consentimiento y tope legal**: CONSUMO_CONVENIO solo entra a la liquidación si el funcionario tiene la
   autorización de descuento registrada (marca + fecha en su vínculo); sin ella, el ítem queda para cobrar aparte.
   El descuento sigue limitado por el neto restante, como hoy los consumos. Solo viaja el documento necesario para
   cruzar (sin sueldo, cargo ni contacto). Antes de prender: misma validación legal que pidió Comercial.
6. **Worker**: corre solo en el proceso del servidor (no en clientes Electron) y toma cada envío con un
   `UPDATE … WHERE estado='PENDIENTE'` condicional (lock). Tope de diferencia en moneda extranjera: 1 % o el
   equivalente a ₲ 50.000 por la cotización del día, el menor. Enums nuevos guardados como texto: el `down` es
   reversible y se prueba up/down/up en Postgres.

## 8. Fuera de alcance
- PdV, cobro de ventas y facturación: no cambian.
- Limpieza de datos de fase 0 (CI de relleno, duplicados, tipos con nombre de persona): tarea aparte con OK.
- Pantallas de Comercial (desktop/PWA).

## 9. Pendientes antes de programar
- De Comercial: ya pasó el contrato de F1–F4 y los vectores del lote (09/12). Falta: vectores de los hash de
  deuda, movimiento y compensación, y el documento GraphQL exacto del emisor (lo leo en su PR #759).
- De Gabriel: OK del plan y si los PRs de Gourmet se mergean juntos al final como en Comercial.
- De las administraciones (no frena el código): saldos, diferencias y responsables.
