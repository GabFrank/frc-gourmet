# Guía de pruebas — Red de convenios entre empresas (#381)

Tres partes: (a) pruebas automáticas, (b) pruebas manuales con dos instalaciones, (c) pruebas de cobro real y de
liquidación. G2b (pagos), G2c (compensación) y G3 (alta/baja) ya tienen motor, IPC y suites automáticas; sus pantallas están
«(en curso)», así que a mano se prueban por IPC/API. Actualización 12/12: todas las partes tienen pestaña en Financiero > Red de convenios; el cierre por lote se reemplazó por G4 v2 (venta por venta, pestañas «Compras a crédito» y «Cierres»).

**Regla de oro**: nunca contra Bodega ni Farmacia reales, ni contra la base de producción de Don Franco. Siempre con
bases de prueba aisladas (SQLite temporal, una base Postgres de prueba o la copia `donfranco_copia`), RUC de prueba
y claves de prueba.

---

## (a) Pruebas automáticas

Todas corren con ts-node (`tsconfig.typeorm.json`) y crean sus bases en una carpeta temporal. Las e2e levantan dos
instalaciones de Gourmet (A y B) que se hablan por el receptor real (`POST /graphql` con `fastify.inject`), con el
mismo transporte que usa FRC Comercial.

| Script | Archivo | Qué cubre |
|---|---|---|
| `npm run test:red-contrato-hash` | `scripts/test-red-contrato-hash-e2e.ts` | Hash v1 igual al de Comercial (Java): `LocalDateTime.toString()`, hora de Asunción (venta 23:30 del último día cae en su mes), montos y textos (NFC, trim), vectores dorados de deuda, movimiento, compensación y de venta y cierre de la G4 v2 (`hashVentaRed`, `hashCierreRed`: venta1, venta2, cierre1, cierre2 de `VentaRedHashTest`). Si Comercial cambia su hash, falla. |
| `npm run test:red-convenios-migracion` | `scripts/test-red-convenios-migracion.ts` | Migraciones de la red (`RedConveniosBase` … `RedConveniosVenta`): up / down / up; crea solo lo nuevo, coincide con las entidades, el interruptor nace apagado y el down no toca otras tablas. |
| `npm run test:red-convenios-base` | `scripts/test-red-convenios-base-e2e.ts` | G1: red apagada, clave inválida o revocada, operación fuera de la lista blanca, ping, entrega, reenvío (DUPLICADO), tipo desconocido (error permanente), otro lado caído (reintento con espera), tope de intentos, reintento manual, dos pasadas del worker a la vez (ninguna manda dos veces). |
| `npm run test:red-convenios-deuda` | `scripts/test-red-convenios-deuda-e2e.ts` | G2a: propuesta y confirmación (CxC + cargo en A, CxP en B), reenvío y propuesta repetida, rechazo, anulación antes y después de confirmar, hash alterado, descuadre y reversión, falta de proveedor (error y «aplicar de nuevo»), moneda extranjera con cotización, duplicado con «forzar», corte de red, permisos IPC, bloqueo de pantallas comunes de CxC/CxP, cada mensaje solo desde su rol, payload igual al de Comercial. |
| `npm run test:red-convenios-mov` | `scripts/test-red-convenios-mov-e2e.ts` | G2b: pago parcial y conciliación (payload de Comercial), duplicado y corte de red, pago total con diferencia dentro del tope, desembolso de préstamo, diferencia fuera del tope, rechazo y anulación, devolución, dólares (tope con la cotización `compraOficial`), mensajes alterados o fuera de rol, el flag `desdeRedConvenios` no entra por params. |
| `npm run test:red-convenios-comp` | `scripts/test-red-convenios-comp-e2e.ts` | G2c: ciclo completo (propuesta, confirmación, aplicación en las dos), duplicado, rechazo, retiro, anulación de común acuerdo y anulación rechazada, hash alterado, permisos. |
| `npm run test:red-convenios-vinculo` | `scripts/test-red-convenios-vinculo-e2e.ts` | G3: documento canónico (vectores de Comercial), alta con 0/1/más de 1 coincidencias, CI de relleno, versión vieja, baja, duplicado por uuid, tope diario, salientes FUNC_ALTA/FUNC_BAJA, `convenioEstadoFuncionarios`, aprobar con límite, permisos. |

### En SQLite (por defecto)

```bash
cd <repo frc-gourmet>
npm run test:red-contrato-hash
npm run test:red-convenios-migracion
npm run test:red-convenios-base
npm run test:red-convenios-deuda
npm run test:red-convenios-mov
npm run test:red-convenios-comp
npm run test:red-convenios-vinculo
```

Resultado esperado: cada línea con `✓` y el script termina con código 0. Cualquier `✗` es falla.

### En Postgres

Hace falta un Postgres local y bases **vacías de prueba** (nunca la de producción). Conexión por `PGHOST`
(por defecto 127.0.0.1), `PGUSER` (postgres) y `PGPASSWORD`.

- `RED_PG=<base>`: corre la migración (up/down/up) en esa base.
- `RED_PG_B=<base>`: en los e2e, la instalación **B** (la que recibe) corre en Postgres, como el servidor de Don
  Franco. Ahí la recepción usa transacciones reales y el índice único decide los duplicados.

```bash
createdb red_test_mig && RED_PG=red_test_mig npm run test:red-convenios-migracion
createdb red_test_b   && RED_PG_B=red_test_b npm run test:red-convenios-base
for t in deuda mov comp vinculo; do
  dropdb --if-exists red_test_b && createdb red_test_b && RED_PG_B=red_test_b npm run test:red-convenios-$t
done
```

Usá una base nueva por corrida para no arrastrar datos.

### G4 v2 (venta por venta)

- `npm run test:red-convenios-venta` (dos instalaciones; `RED_PG_B=<base>` para Postgres): huella venta1, «sin conexión
  no hay convenio» (red caída, bandeja trabada, cliente común, red apagada, límite asignado), VIGENTE /
  PENDIENTE_VINCULO, reclamo, retiro, rechazo y los cambios cruzados (corrección y anulación).
- `npm run test:red-convenios-cierre` (`RED_PG_B=<base>`): cierre frenado por envíos sin entregar, reemisión con
  versión nueva, una sola deuda CONVENIO, descuadre por EN_RECLAMO, saldo negativo arrastrado y cancelado, reparto con
  tope entre empresas, DESCUENTO_APLICADO / REVERTIDO sin mover caja.
- `npm run test:red-convenios-aviso-aprobar` (handlers reales de liquidación): el borrador no avisa; aprobar encola
  DESCUENTO_APLICADO; volver a borrador encola DESCUENTO_REVERTIDO y deja copia sin avisar; re-aprobar avisa con uuid
  nuevo; pagar (directo o consolidado) no repite; anular revierte solo lo avisado; NO_DESCONTAR avisa en el momento;
  el automático se frena con la aprobación automática.
- `npm run test:red-contrato-hash`: los 4 vectores de Comercial (`VentaRedHashTest`).
- Antes del merge, además: `npm run build`, `check`, `test:all` y `test:locks-pg` sin fallas nuevas sobre develop.

---

## (b) Pruebas manuales con dos instalaciones

### Preparación del entorno

Opción 1 — **Gourmet contra Gourmet**: dos instalaciones en modo servidor (A = «Don Franco prueba», B = «par de
prueba»), cada una con su base aislada (por ejemplo dos bases Postgres de prueba, o la copia `donfranco_copia` en A).
Cada una con https (certificado de prueba) y alcanzable por la otra.

Opción 2 — **Gourmet contra un FRC Comercial de prueba**: una instancia de Comercial levantada en la estación
(Java 17 + Maven) o el servidor de prueba de Comercial, con su red apagada salvo para Gourmet de prueba. Es la
prueba de contrato que hay que pasar antes de prender con Don Franco.

En las dos: RUC de prueba (no los reales), clientes y proveedores de prueba, usuarios con `RED_CONVENIOS_ADMIN` y otro
solo con `RED_CONVENIOS_TESORERIA`. Modo oscuro activado para las capturas de UI.

Capturas: guardá cada una con el número de paso (`P01-empresas.png`, …).

### B1. Conexión (G1)

| Paso | Acción | Resultado esperado | Captura |
|---|---|---|---|
| 1 | En A, con usuario sin permiso, buscar el menú. | No aparece «Red de convenios». | — |
| 2 | Con ADMIN, Financiero > Red de convenios. Interruptor apagado. | Pantalla con interruptor apagado, sin empresas. | P01 |
| 3 | Desde afuera: `curl -X POST https://A/graphql` con cualquier cuerpo. | HTTP 404 «No encontrado» (red apagada). | — |
| 4 | Alta de B en A: RUC sin DV. | Error «RUC inválido». | — |
| 5 | Alta con URL `http://`. | Error «tiene que ser https». | — |
| 6 | Alta correcta (RUC `número-DV`, URL https, cliente y proveedor de prueba). | Se guarda; nombre en mayúsculas. | P02 |
| 7 | «Emitir clave» en A. | Muestra `frc_cv_…` una vez; tras «Ya la guardé» solo queda el prefijo. | P03 (tapar la clave) |
| 8 | Repetir 6–7 en B con los datos de A. Cruzar claves y «Guardar clave» en cada lado. | Cada fila indica que hay clave saliente. | P04 |
| 9 | Prender el interruptor en A y en B; activar el par. | Interruptor prendido. | — |
| 10 | `curl` a A sin cabecera `X-Convenio-Token`. | HTTP 401 «Clave de convenio inválida». | — |
| 11 | `curl` con clave válida y una query que no sea `convenioPing`/`convenioRecibir`. | HTTP 400 «PERMANENTE: Operación no permitida». | — |
| 12 | `curl` con clave válida y `{ convenioPing { nombre ruc versionContrato empresaParId } }`. | `data.convenioPing` con nombre y RUC de A, versión "1". | P05 |
| 13 | «Probar conexión» en A. Esperar 30 s y «Actualizar». | Bandeja: PING en ENVIADO. Igual desde B. | P06 |
| 14 | Apagar B (o la red de B) y «Probar conexión» en A. | PING en PENDIENTE con error y próximo intento (60 s, 120 s…). | P07 |
| 15 | Prender B. | En la siguiente pasada pasa a ENVIADO. | — |
| 16 | Revocar la clave entrante de A que usa B y probar desde B. | En B el PING falla (HTTP 401) y reintenta. | P08 |
| 17 | Emitir clave nueva en A, guardarla en B, «Reintentar» en B. | ENVIADO. | — |

### B2. Deuda entre empresas (G2a)

| Paso | Acción | Resultado esperado | Captura |
|---|---|---|---|
| 1 | En A, Deudas > Proponer: par B, A ACREEDORA, SALDO_INICIAL, PYG, 1.500.000, concepto. | Deuda en PROPUESTO en A; en B aparece PROPUESTO tras la pasada del worker. | P10 |
| 2 | En A intentar «Confirmar» la propia. | No se permite: solo confirma quien no propuso. | — |
| 3 | En B «Confirmar». | B: CONFIRMADO → APLICADO, CxP al proveedor «A». A: APLICADO, CxC al cliente «B» y cargo en su cuenta. | P11, P12 |
| 4 | Ver «Historial» en las dos. | Eventos con origen LOCAL/PAR y estados en orden. | P13 |
| 5 | En A, ir a CxC y tratar de cobrar esa cuenta; en B, pagarla desde CxP o pago consolidado. | Bloqueado: «Esta cuenta es una deuda entre empresas…». | P14 |
| 6 | Proponer otra igual. | Aviso de duplicado; solo pasa con «forzar». | — |
| 7 | Proponer una PRESTAMO y en B «Rechazar» con motivo. | RECHAZADO en las dos, sin CxC/CxP. | P15 |
| 8 | Proponer y, antes de que B confirme, «Pedir anulación» en A. | ANULACION_PENDIENTE → ANULADO en las dos. | — |
| 9 | Intentar «Pedir anulación» de una ya APLICADA. | Rechazado: solo se pide la anulación de una PROPUESTO. | P16 |
| 10 | Proponer en USD con cotización de compra cargada. | CxC/CxP con monto convertido; cotización aplicada guardada. | P17 |
| 11 | En B quitar el proveedor del par y confirmar una nueva. | Queda CONFIRMADO con el error a la vista. Cargar proveedor y «Aplicar de nuevo» → APLICADO. | P18 |
| 12 | Usuario solo TESORERÍA. | Ve deudas e historial; no puede proponer ni confirmar. | — |
| 13 | Corte: apagar B, proponer en A, prender B. | La propuesta llega sola cuando B vuelve. | — |

DESCUADRE (dos copias con distinto hash) y hash alterado se cubren en el test automático; a mano no se recomienda.

### B3. Pagos (G2b — pantalla en curso: se prueba por IPC/API)

Métodos `red-convenios-mov-*` (ver la guía de la API). Siempre informa la que manda la plata y concilia la que la recibe.

| # | Paso | Resultado esperado |
|---|---|---|
| 1 | B (deudora) `mov-pagar` parcial por caja mayor. | En B: movimiento EMISOR INFORMADO; en A llega MOV_INFORMADO (ARBITRO, INFORMADO). |
| 2 | A `mov-conciliar` con el mismo monto. | CONCILIADO en las dos; el saldo de la deuda baja en las dos. |
| 3 | Pago total con diferencia dentro del tope (1 % y como mucho ₲ 50.000), conciliar con motivo. | CONCILIADO; la deuda queda saldada. |
| 4 | Desembolso de un PRESTAMO desde A (`mov-desembolsar`). | Solo la acreedora; desde B: «El desembolso lo registra la empresa que presta». |
| 5 | Diferencia fuera del tope: `mov-diferencia` con motivo. | DIFERENCIA; el emisor puede `mov-pedir-anulacion` → ANULACION_PENDIENTE → decide el otro → ANULADO. |
| 6 | Pedir anulación de uno CONCILIADO. | Rechazado: «si ya se concilió, la otra empresa lo devuelve». |
| 7 | `mov-devolver` del conciliado. | Nuevo movimiento DEVOLUCION en sentido contrario; se concilia igual. Una devolución no se devuelve. |
| 8 | En dólares con cotización. | El tope se calcula con la cotización de compra. |
| 9 | Pagar la CxP de la red desde CxP común. | Bloqueado («…deuda entre empresas de la red de convenios…»). |

Para cada uno: saldo de la deuda en las dos, caja mayor o banco (los asientos de caja/banco dependen de
`red-movimiento-asientos.ts`), y el mensaje `MOV_*` en la bandeja.

### B4. Compensación (G2c — pantalla en curso: se prueba por IPC/API)

Con una CxC y una CxP abiertas con el mismo par y moneda: `comp-proponer` con los ítems (los dos lados suman igual),
`comp-confirmar` del otro lado (las dos bajan el mismo monto, sin mover caja), `comp-rechazar` con motivo,
`comp-retirar` (solo la proponente, en PROPUESTO), `comp-pedir-anulacion` + `comp-aceptar-anulacion`, y anulación
rechazada (`comp-rechazar-anulacion`, con motivo). Solo con `RED_CONVENIOS_ADMIN`: con tesorería sola, sin permiso.

### B5. Alta y baja de funcionarios (G3 — pantalla en curso: se prueba por IPC/API)

| Caso | Resultado esperado |
|---|---|
| ALTA de un documento que no existe en B | Cliente creado con crédito apagado; vínculo PENDIENTE_APROBAR. `vinculo-aprobar` con límite → VINCULADO. |
| ALTA de un documento que existe una vez | VINCULADO a ese cliente, en el convenio del par. |
| ALTA con CI de relleno o documento repetido | REVISAR (con motivo). `vinculo-vincular` asocia a mano el cliente; las altas siguientes no pisan esa decisión. |
| ALTA repetida o con versión vieja | Se descarta (responde OK). |
| BAJA | Vínculo en BAJA, crédito apagado; no borra el cliente ni toca la deuda. Un alta vieja posterior se descarta. |
| Alta/egreso de un funcionario de A con convenio | Sale FUNC_ALTA / FUNC_BAJA a cada par. |
| Aprobar un vínculo en BAJA o sin cliente | Error («El funcionario está de baja» / «vinculalo a mano primero»). |
| `vinculo-autorizacion` true/false | Marca la autorización de descuento firmada. |
| RUC sin DV como documento | Inválido. |

### B6. Compras a crédito y cierre (G4 v2, venta por venta)

| Caso | Esperado |
|---|---|
| Venta a crédito a un vinculado con la red encendida y conexión | Se cobra; aparece en «Emitidas» y en la otra empresa como VIGENTE. |
| Lo mismo con la otra empresa caída (más de 5 min sin contacto) | La caja no deja cerrar a crédito y dice «Sin conexión… Cobrá con otro medio». |
| Venta a crédito a un cliente común | Igual que siempre. |
| Reclamo desde «Recibidas» | Las dos quedan EN_RECLAMO; no se descuenta y pasa al período siguiente. |
| «No descontar» | No entra al recibo; sigue en la deuda; la vendedora repone el crédito. |
| Cierre del día 1 con una compra sin entregar | El cierre espera; sale cuando se entrega. |
| Total del cierre negativo | Sin deuda; pasa al cierre siguiente o «Cancelar saldo». |

---

## (c) Cobro real y liquidación (antes del merge de G4 v2)

Se hace **en la copia** `donfranco_copia` o en la vista previa, nunca en producción.

### C1. Cobro real (Gourmet vendedora)

1. Backup de la copia. Anotar: saldo del cliente funcionario, estado de caja.
2. Encender la red en la copia con un par de prueba que responda PING. Abrir caja y **vender a crédito** a un
   funcionario vinculado del par, y **al contado** una venta común (control).
3. Verificar: la venta y su CPC iguales a antes; la caja no se movió por la venta a crédito; nació la venta de la red
   (VIGENTE) y el par la recibió; el ticket se imprime igual.
4. Cortar el par (URL inválida) y esperar 5 minutos: la venta a crédito del vinculado se rechaza con el aviso; una
   venta a crédito a un cliente común sigue funcionando.
5. Apagar la red: la venta a crédito del vinculado vuelve a funcionar como siempre.

Capturas: venta, CPC, caja, pestaña «Compras a crédito» y el aviso de la caja.

### C2. Liquidación (Gourmet empleadora)

1. Funcionario de prueba con compras recibidas del par (una VIGENTE, una EN_RECLAMO, una NO_DESCONTAR).
2. Generar el borrador del mes: una línea «COMPRAS EN <par> - aaaa-mm» solo con la VIGENTE, sin pasar el neto; anexo.
3. Verificar en el par: todavía **no** llegó nada (el borrador no avisa).
4. Aprobar la liquidación: en el par, DESCUENTO_APLICADO recibido y crédito repuesto sin mover caja.
5. Volver a borrador: en el par, DESCUENTO_REVERTIDO y crédito vuelto a ocupar. Aprobar de nuevo: aviso nuevo.
6. Anular la liquidación: DESCUENTO_REVERTIDO y crédito vuelto a ocupar.

Capturas: borrador con la línea, anexo, aprobación, vuelta a borrador, reversión.

### Comparación con el PDF (primer mes)

Con los datos reales del mes anterior **en la copia**: armar el cierre y compararlo, funcionario por funcionario,
con el PDF que mandó cada empresa (en G4 v2: el reporte del período de la pestaña «Compras a crédito»). Toda diferencia se explica antes de prender.
