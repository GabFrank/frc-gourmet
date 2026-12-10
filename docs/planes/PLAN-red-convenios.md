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
   la autenticación y los campos de cada mensaje se copian de los DTO de Comercial y quedan escritos en
   `docs/convenios/contrato-red.md` de Gourmet antes de programar G1 (hoy solo está escrito el de lote).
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
4. **Receptor propio, no `/api/rpc`**: ruta `POST /api/red/...` (la que use Comercial) con clave técnica por empresa
   par (hash en la base, comparación en tiempo constante), lista blanca de tipos de mensaje, límite de tamaño y
   rate limit. Corre como un usuario de sistema «Red de convenios» inactivo y sin roles (mismo patrón que
   `SISTEMA_ONLINE` de #357). Nada del receptor llama handlers genéricos.
5. **Bandeja de salida** `red_envio` (uuid, empresa_par, tipo, cuerpo JSON, estado PENDIENTE/ENVIADO/ERROR_PERMANENTE,
   intentos, próximo intento, último error) y bandeja de entrada `red_recibido` (uuid de envío UNIQUE → responde
   `DUPLICADO`). Worker `setInterval` como el de acreditaciones (backoff exponencial hasta 1 h, tope de días y
   aviso). El mensaje se inserta en la misma transacción que el cambio de negocio.
6. **Interruptor general** `red_convenios.habilitada` (por defecto apagado) y por empresa par. Apagado: no hay
   worker, el receptor responde 404 y no aparece el menú. Así se mergea sin cambiar nada en Don Franco.
7. **Sucursal**: Gourmet es de una sucursal. En los ítems del lote, `sucursalId` y `cuotaSucursalId` = null
   (a confirmar con Comercial que lo acepta en el hash como vacío).
8. **Hash v1 compatible con Java**: `LocalDateTime.toString()` (omite segundos en :00, recorta fracciones a
   3/6/9 dígitos) y `BigDecimal.toPlainString()` en escala 0, nombre trim+NFC. Se implementa un formateador propio
   con **vectores dorados** que genera Comercial (mismos lotes → mismo hash en los dos lados).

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
    `venta.fecha_cierre` de la venta a crédito; confirmar con Comercial), una línea por cuota abierta de CPC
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
- **Consultas viejas que suman CxC/CxP**: los tipos DEUDA_EMPRESA se excluyen explícitamente; test de regresión de
  resúmenes de caja mayor, saldo de cliente y reportes de CxP.

## 7. Vuelta atrás
- Apagar el interruptor (sin redeploy): se detiene el worker y el receptor.
- Migraciones aditivas con `down`; probado up/down/up en SQLite y Postgres.
- Sin cambios a datos existentes en las migraciones. La carga de saldos iniciales y la limpieza de fase 0 son
  aparte, con backup y OK de Gabriel.

## 8. Fuera de alcance
- PdV, cobro de ventas y facturación: no cambian.
- Limpieza de datos de fase 0 (CI de relleno, duplicados, tipos con nombre de persona): tarea aparte con OK.
- Pantallas de Comercial (desktop/PWA).

## 9. Pendientes antes de programar
- De Comercial: contrato escrito de F1–F3 (sobre, ruta, autenticación, campos) y vectores dorados del hash.
- De Gabriel: OK del plan y si los PRs de Gourmet se mergean juntos al final como en Comercial.
- De las administraciones (no frena el código): saldos, diferencias y responsables.
