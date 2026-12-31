# Manual de puesta en marcha — Red de convenios entre empresas

Para el administrador de FRC Gourmet en Don Franco.
La red conecta a Don Franco (Gourmet) con Bodega Franco y Farmacia (FRC Comercial). Reemplaza el ida y vuelta
de PDFs de fin de mes y las cargas a mano de deudas entre empresas.

Estado del desarrollo (10/12/2026, issue #381):

| Fase | Qué trae | Estado en Gourmet |
|---|---|---|
| G1 | Empresas par, claves, receptor, bandeja, interruptor | Programada, con pantallas (sin mergear) |
| G2a | Deudas entre empresas (saldo inicial, préstamo) | Programada, con pantalla (sin mergear) |
| G2b | Pagos, cobros, desembolsos y devoluciones de esas deudas | Programada, con pestaña Pagos (sin mergear) |
| G2c | Compensación de deudas (CxC contra CxP) | Programada, con pestaña Compensaciones (sin mergear) |
| G3 | Alta y baja de funcionarios entre empresas | Programada, con pestaña Funcionarios (sin mergear) |
| G4 v2 | Venta por venta: cada compra a crédito viaja al momento, reclamos, descuento en la liquidación (`CONVENIO_RED`) y cierre del día 1 con una sola deuda | Motor, IPC (`red-venta-*`, `red-cierre-*`) y pestañas «Compras a crédito» y «Cierres». Borradores automáticos detrás de `rrhh.liquidacion.auto.enabled` (apagado) |

Lo marcado «(en curso)» todavía no está en el sistema. Mientras la pantalla de una fase esté «(en curso)», sus
operaciones existen en el servidor (métodos `red-convenios-*`) pero no tienen botones: no se usan en producción.

---

## 1. Requisitos

- **Versión**: una versión de Gourmet que incluya la red (G1 y G2a como mínimo). Hasta el merge de las fases, no
  está en producción. Confirmar con desarrollo el número de versión antes de empezar.
- **Servidor**: la instalación de Don Franco tiene que correr en **modo servidor**. La bandeja de salida solo
  trabaja en el servidor, no en las cajas ni en los clientes.
- **Dirección https pública**: el servidor de Don Franco tiene que tener una dirección `https://...` a la que
  lleguen Bodega y Farmacia desde afuera. Ellas llaman a `https://<dirección>/graphql`. Sin https no se acepta.
  Ojo: si el servidor se cae (ya pasó, error 530), los mensajes esperan en la bandeja del otro lado; no se pierden.
- **Dirección de cada par**: la dirección https de la API de Bodega y de Farmacia (la que da FRC Comercial).
- **Interruptor general apagado**: viene apagado por defecto. Con la red apagada no corre la bandeja, el receptor
  responde «no encontrado» y no aparece nada hacia afuera. Se prende recién al final (paso 8).
- **RUC propio** cargado en la configuración de la empresa (Don Franco): la red lo usa para identificarse. Sin él,
  no se pueden proponer deudas.
- **Backup** de la base de Don Franco antes de cualquier carga.

## 2. Permisos

Se asignan en Sistema > Roles y permisos. Hay dos permisos nuevos, del módulo FINANCIERO:

| Permiso | Para quién | Qué permite |
|---|---|---|
| `RED_CONVENIOS_ADMIN` | Administración (1 o 2 personas) | Ver el menú, dar de alta empresas, emitir y revocar claves, prender y apagar, proponer, confirmar, rechazar, anular y aplicar deudas. Compensaciones y aprobación de vínculos de funcionarios (G2c/G3). |
| `RED_CONVENIOS_TESORERIA` | Tesorería | Ver las deudas y su historial. Registrar pagos, desembolsos, conciliaciones, diferencias, anulaciones y devoluciones de deudas (G2b). |

- El menú «Red de convenios» hoy se muestra solo con `RED_CONVENIOS_ADMIN`.
- **RRHH**: la revisión de los consumos de funcionarios de Don Franco antes de la liquidación (pestaña «Compras a crédito», vista «Recibidas»). El
  permiso exacto para RRHH todavía no está definido en el código.
- El sistema crea solo un usuario técnico «SISTEMA_RED_CONVENIOS» (inactivo y sin roles). Lo que llega de las
  otras empresas queda registrado a su nombre. **No lo actives ni le des roles.**

## 3. Checklist antes de prender (fase 0)

No prender la red con ningún par hasta tener todo esto tildado:

- [ ] **Saldos entre empresas confirmados** por escrito por las dos administraciones (Don Franco y cada par).
- [ ] **Diferencias aclaradas**: cualquier diferencia entre lo que cada empresa tiene anotado se resuelve antes,
      no dentro de la red.
- [ ] **Responsable por empresa**: un nombre y teléfono en Don Franco, en Bodega y en Farmacia.
- [ ] **Limpieza de personas**: CI de relleno (por ejemplo 0, 1, 123), clientes duplicados y tipos de cliente con
      nombre de persona, revisados y corregidos. Es una tarea aparte, con backup y OK de Gabriel.
- [ ] **Validación legal** del descuento en liquidación (la misma que pidió Comercial).
- [ ] **Autorización de descuento firmada** por cada funcionario de Don Franco que compra en Bodega o Farmacia.
      Sin ella, su consumo se marca «no descontar» (sigue en la deuda entre empresas).
- [ ] Cliente y proveedor que representan a cada empresa par, creados en Gourmet (paso 4).
- [ ] Backup reciente de la base.

## 4. Alta de cada empresa par

Financiero > Red de convenios > Empresas. Una fila por empresa (Bodega Franco, Farmacia).

| Campo | Qué poner |
|---|---|
| Nombre | Nombre de la empresa (se guarda en mayúsculas). |
| RUC | Con dígito verificador: `número-DV` (ej. `80012345-6`). Sin DV no se acepta. No se puede repetir. |
| Dirección (URL de la API) | La dirección `https://` de FRC Comercial de esa empresa. `http` no se acepta. |
| Cliente | El cliente de Gourmet que representa a la empresa. Ahí van las deudas **a favor** de Don Franco (CxC). Tiene que existir. |
| Proveedor | El proveedor de Gourmet que representa a la empresa. Ahí van las deudas **de** Don Franco con ella (CxP). Tiene que existir. |
| Convenio | El convenio de sus funcionarios (hoy: 1 «Funcionarios Bodega», 2 «Funcionarios Farmacia»). Se usa en G3 y G4. |
| Día de corte | Ya no se usa: el período es el mes calendario y se cierra el día 1 a las 00:01. |
| Inicio de la red | Fecha (AAAA-MM-DD) desde la que «Sincronizar ventas» manda las compras a crédito ya hechas. |
| Activa | Dejala **apagada** hasta terminar los pasos 5 y 6. |

Consejo: si el cliente o el proveedor de la empresa todavía no existen, crealos antes en Personas > Clientes y
Compras > Proveedores, con el mismo RUC.

## 5. Claves: emitir, pasar y guardar

Cada empresa emite la clave con la que **la otra** la va a llamar. Hay dos claves por par:

1. **Clave entrante (la que emitís vos)**: en la fila de la empresa, «Emitir clave». Aparece una clave que empieza
   con `frc_cv_`. **Se muestra una sola vez**: Gourmet guarda solo una huella (hash), no la clave.
   - Pasala al responsable del par por un **canal seguro**: en persona, llamada, o un gestor de contraseñas
     compartido. **Nunca** por grupo de WhatsApp, correo común ni captura de pantalla.
   - Si se pierde o se filtra: emití otra y revocá la vieja. Puede haber varias vigentes a la vez para cambiarla
     sin cortar el servicio.
2. **Clave saliente (la que te da el par)**: el par emite en su FRC Comercial la clave con la que Gourmet lo llama.
   Pegala con «Guardar clave». Tiene que empezar con `frc_cv_`. Se guarda en el llavero del sistema del
   servidor, no en la base. La pantalla solo muestra si hay o no hay clave guardada.

## 6. Probar la conexión

1. Activá la empresa par (campo «Activa»).
2. Con el interruptor general todavía apagado, la bandeja no envía. Para probar hace falta prenderlo un momento
   (paso 8) o hacerlo en el entorno de pruebas primero (ver GUIA-PRUEBAS-RED.md).
3. «Probar conexión» deja un mensaje `PING` en la bandeja. El servidor lo manda en la siguiente pasada (cada 30 s).
4. Mirá la bandeja:
   - **ENVIADO**: la conexión anda en este sentido.
   - **PENDIENTE con error**: reintenta solo (60 s, 120 s, 240 s… hasta 1 hora, máximo 20 intentos). Leé el error:
     «Falta la clave» (paso 5.2), «HTTP 401» (la clave que pegaste está mal o el par no la tiene activa),
     «HTTP 404» (el par tiene la red apagada), error de conexión (dirección mal o servidor caído).
   - **ERROR**: no reintenta más. Corregí la causa y usá «Reintentar».
5. Pedile al par que haga lo mismo desde su lado. Tienen que andar los **dos sentidos**.

## 7. Carga de saldos iniciales

Lo que ya se deben las empresas al arrancar se carga como deuda de tipo **SALDO_INICIAL**. Ejemplo conocido: las
4 CxP de bebidas a Bodega (≈ ₲ 10,4 M) pasan a la red **solo con el OK de las dos administraciones**; hasta
entonces no se toca nada.

Cómo funciona (pestaña Deudas):

1. Una de las dos empresas **propone** la deuda: empresa par, si Don Franco es ACREEDORA o DEUDORA, tipo
   SALDO_INICIAL, moneda, monto (guaraníes sin decimales; otras monedas con 2), fecha, vencimiento, cuotas e
   interés si corresponde, y concepto.
2. La otra empresa la ve en estado **PROPUESTO** y la **confirma** o la **rechaza** (con motivo). Solo confirma o
   rechaza la empresa que **no** propuso.
3. Confirmada, se **aplica**: en la acreedora queda una cuenta por cobrar al cliente de la empresa par; en la
   deudora, una cuenta por pagar al proveedor de la empresa par. En moneda extranjera se usa la cotización de
   compra más reciente.
4. Si al aplicar falta algo (cliente, proveedor, cotización), queda en **CONFIRMADO** con el error a la vista.
   Corregilo y usá «Aplicar de nuevo».
5. Si los datos de las dos copias no coinciden queda en **DESCUADRE**: quien propuso pide la reversión y se vuelve
   a proponer bien.
6. Para dar marcha atrás, quien propuso **pide la anulación** (con motivo). Hoy solo se puede mientras la deuda
   está en PROPUESTO. Una deuda ya confirmada o aplicada no tiene anulación en G2a: se corrige con otra deuda o con
   las herramientas de pagos y compensación (G2b/G2c, sección 9).

Importante: esas cuentas **no** se cobran, pagan ni cancelan desde las pantallas comunes de CxC/CxP, cobro
consolidado ni lotes. El sistema lo bloquea con un aviso. Se pagan o cobran desde la red (G2b) o se compensan (G2c).
Antes de cargar: **no** cargues por la red una deuda que ya está cargada a mano en CxP/CxC, porque queda dos veces.
Primero se decide con la administración cuál queda.

## 8. Encender el interruptor

Financiero > Red de convenios > interruptor general. Al prenderlo:
- arranca la bandeja de salida (solo en el servidor),
- el receptor `/graphql` empieza a aceptar mensajes de empresas par **activas** con clave válida.

Orden recomendado: checklist completo → empresas cargadas y claves cruzadas → prender → probar conexión en los
dos sentidos → saldos iniciales → recién después, operación diaria.

## 9. Operación por fases

- **Préstamos entre empresas** (G2a): proponer PRESTAMO igual que el saldo inicial.
- **Pagos y cobros** de esas deudas (G2b). Siempre informa la que **manda** la plata y
  concilia la que la **recibe**:
  1. La deudora registra el **pago** (o la acreedora el **desembolso** de un préstamo) indicando caja mayor o
     banco, moneda, monto y cotización si la moneda es otra. Queda **INFORMADO** y viaja al par (`MOV_INFORMADO`).
  2. La que recibe lo **concilia** (registra la entrada en su caja o banco): **CONCILIADO**. Si llegó un monto
     distinto, se concilia con motivo dentro del tope (1 % del monto y como mucho ₲ 50.000 equivalentes) o se
     rechaza por **DIFERENCIA** (motivo obligatorio).
  3. La que mandó la plata no anula por su cuenta: **pide la anulación** (solo en INFORMADO o DIFERENCIA) y decide
     la otra (ANULACION_PENDIENTE → ANULADO).
  4. Lo **conciliado no se anula**: quien lo recibió hace una **devolución** (otro movimiento, que se concilia igual).
  Permiso `RED_CONVENIOS_TESORERIA` (o admin).
- **Compensación** (G2c; pantalla en curso): una empresa propone cancelar CxC contra CxP con la misma empresa y
  moneda (los dos lados suman igual); la otra la **confirma** (se aplica sin mover caja) o la **rechaza** con
  motivo. Quien propuso puede **retirarla** antes de la respuesta. Una aplicada se anula de común acuerdo: una pide
  la anulación con motivo y la otra la acepta o la rechaza. Plazo de respuesta por defecto: 72 horas. Solo
  `RED_CONVENIOS_ADMIN`.
- **Alta y baja de funcionarios** (G3; pantalla en curso): cuando Bodega o Farmacia dan de alta un funcionario,
  llega solo (`FUNC_ALTA`) y se busca el cliente por documento (CI sin puntos ni ceros adelante). Si se encuentra,
  queda **VINCULADO**; si no hay cliente, se crea con crédito apagado y queda **PENDIENTE_APROBAR**; si hay dudas
  (duplicados, CI de relleno, datos que no cierran), queda para **REVISAR**. Un administrador puede vincular a mano
  el cliente correcto, mandarlo a revisar o **aprobarlo con un límite**: aprobar es lo único que habilita crédito.
  La baja (`FUNC_BAJA`) deja el vínculo en **BAJA** y apaga el crédito; no borra ni toca la deuda. También se marca
  si el funcionario firmó la **autorización de descuento**. Los funcionarios de Don Franco con convenio viajan solos
  a cada par al darlos de alta o de baja.
- **Compras a crédito venta por venta** (G4 v2): cuando un funcionario vinculado de otra empresa compra a crédito en
  Don Franco, la venta viaja **en el momento** a su empresa (`VENTA_CONVENIO`). **Sin conexión no hay convenio**: si la
  red está encendida y no hubo contacto con esa empresa en los últimos 5 minutos, o hay envíos trabados, la caja no deja
  cerrar la venta a crédito de ese funcionario y avisa «Sin conexión con <empresa>… Cobrá con otro medio». Con la red
  apagada, la caja funciona como siempre. Antes de encender, avisar a los cajeros de Don Franco.
- Del lado de Don Franco como empleador (pestaña «Compras a crédito», vista «Recibidas»), RRHH puede **reclamar** una
  compra (no la reconoce, monto, no es funcionario), **retirar** el reclamo, marcar **no descontar** (sigue en la deuda
  entre empresas) o **vincular** una compra que llegó sin funcionario. En la vista «Emitidas», el administrador puede
  **corregir** el monto, **anular** o **rechazar un reclamo** con evidencia.
- **Liquidación**: el borrador trae una línea por empresa («COMPRAS EN <empresa> - aaaa-mm», concepto `CONVENIO_RED`)
  con las compras vigentes, de la más vieja a la más nueva, sin pasar el neto. El detalle por compra es el anexo del
  recibo. El borrador todavía no avisa a nadie: al **aprobar** la liquidación se le avisa a la otra empresa
  (`DESCUENTO_APLICADO`) y ella le repone el crédito al funcionario, sin mover caja (si se paga una aprobada que no se
  había avisado, el aviso sale al pagar). Si la aprobada vuelve a borrador, la otra empresa recibe la reversión
  (`DESCUENTO_REVERTIDO`) y al aprobar de nuevo recibe un aviso nuevo. Si se anula, se revierte lo avisado. Una compra
  ya descontada que después se anula o baja de monto vuelve como reintegro (`CONVENIO_RED_REINTEGRO`) en la
  liquidación siguiente.
- **Cierre del día 1** (pestaña «Cierres»): a las 00:01 la empresa que vendió cierra el mes anterior con cada empresa.
  No sale mientras queden compras de ese par sin entregar. La otra lo compara y lo confirma (o avisa el descuadre) y
  queda **una sola deuda CONVENIO** por empresa y mes. Un cierre confirmado no se reabre: lo que cambie después entra
  como ajuste en el mes siguiente. Si el total da a favor de la otra empresa, pasa al cierre siguiente o se cancela a
  mano con «Cancelar saldo» (deuda PRESTAMO que la otra confirma).
- **Borradores automáticos**: con `rrhh.liquidacion.auto.enabled` encendido (apagado por defecto), cuando todos los
  cierres del mes están confirmados el sistema arma solo los borradores de liquidación. Aprobar y pagar sigue siendo
  manual. Si está encendida la aprobación automática (`rrhh.liquidacion.auto.aprobar.enabled`), este automático no
  corre: lo cubre aquella.

## 10. Primer mes en paralelo

Los primeros 1 o 2 meses:
- se sigue pidiendo y usando **el PDF de siempre** para descontar,
- la red arma el cierre igual, y se **compara** el reporte del período contra el PDF, línea por línea,
- **no** se descuenta dos veces: mientras tanto no se aprueban liquidaciones con `CONVENIO_RED` (o se marca «no descontar»).
- Recién con dos cierres iguales (o diferencias explicadas) se pasa a descontar por la red y se deja el PDF.

## 11. Monitoreo de la bandeja

Pestaña Bandeja. Revisar **todos los días** los primeros meses, después una vez por semana.

| Estado | Qué significa | Qué hacer |
|---|---|---|
| PENDIENTE | Esperando turno o reintentando tras un error. | Nada si es reciente. Si lleva horas, leer el error. |
| ENVIANDO | Lo está mandando el servidor ahora. | Nada. Si queda trabado, se libera solo a los 2 minutos. |
| ENVIADO | El otro lado lo recibió (OK o DUPLICADO). | Nada. |
| ERROR | No se reintenta más: 20 intentos o error «PERMANENTE». | Leer el error, corregir y «Reintentar». |

- «Reintentar» vuelve a mandar **el mismo mensaje con el mismo identificador**: si el otro lado ya lo tenía,
  responde DUPLICADO y no se aplica dos veces.
- Un error PERMANENTE (hash distinto, RUC ajeno, tipo desconocido) no se arregla reintentando: hay que hablar con
  el responsable del par y con desarrollo.

## 12. Vuelta atrás

- **Apagar el interruptor general** (no hace falta reinstalar): se detiene la bandeja y el receptor deja de
  aceptar (responde «no encontrado»). También se puede desactivar solo una empresa par.
- **Mensajes en vuelo**: los que estaban por salir quedan PENDIENTE y salen solos al volver a prender. Los que el
  par nos mande mientras está apagado esperan en su bandeja y reintentan. Nada se pierde ni se duplica.
- **Si las dos empresas quedan desparejas** (una aplicó y la otra no): no corregir a mano en CxC/CxP. Se reconcilia
  por la red (cada cierre se compara venta por venta y un descuadre trae el detalle) o se anula de común acuerdo.
- **Anulaciones**: una deuda se anula con «Pedir anulación» desde quien la propuso, solo mientras está PROPUESTO. Un cierre
  confirmado no se reabre: se corrige con un ajuste en el cierre siguiente.
- **Apagado seguro a mitad de mes**: apagar el interruptor deja como están las compras vigentes, los reclamos y los
  cierres sin respuesta; la bandeja guarda los envíos y salen sin duplicarse al volver a encender. Mientras está
  apagada, la caja cobra a los vinculados como a cualquier cliente (sin viajar a la otra empresa): al volver a encender,
  «Sincronizar ventas» manda las que faltan.
- **Clave comprometida**: revocá la clave entrante de ese par y emití otra. Pedile al par que haga lo mismo con la suya.
- **Pasar una deuda a manual**: existe la marca `manual_desde` que devuelve una cuenta de la red a las pantallas
  comunes. Hoy no tiene botón: se hace solo con desarrollo y OK de Gabriel.
- La migración de bajada de G4 v2 se niega si ya hay cierres confirmados o liquidaciones con `CONVENIO_RED`: desde el
  primer cierre real, la vuelta atrás es apagar la red.
- Las tablas nuevas se pueden quitar con las migraciones de bajada (las migraciones no tocan datos existentes). Lo
  ya operado (cobros, altas) no se deshace con eso: se deshace con anulaciones.
