# PLAN — Facturación electrónica: frc-efact como centro y Gourmet emitiendo sin conexión

*Estado: plan para auditoría (02/12/2026). Nada implementado. Sigue la pausa de implementaciones: cada fase arranca solo con OK explícito de Gabriel.*

## 1. Problema y decisión

- Gourmet hoy emite facturas pre-impresas y auto-impresas. El tipo `ELECTRONICA` existe (`factura.entity.ts`), el timbrado tiene la marca de electrónico y la base guarda CSC y CDC, pero **no se arma el XML, no se firma y no se envía a SIFEN**.
- Decisión de Gabriel (02/12): **frc-efact es el centro oficial de la facturación electrónica de todos los FRC**. Gourmet tiene que poder **facturar sin conexión** y mandar después **por lotes** a efact. El cambio en efact lo hace el CEO FRC Gourmet (repo en su estación). El despliegue de efact a Hetzner lo hacen Gabriel o Mr iMac.

## 2. Cómo está efact hoy (verificado en el código, `frc-efact` v1.2.0, compila en la estación)

- API de integración v1 (`/v1/integracion/documentos`): solo **consulta** por CDC (JSON, XML y KuDE). Scope `de:consultar`.
- La emisión se hace desde el panel. `SifenService.enviarLote` **no envía el XML guardado tal cual**: lo vuelve a parsear a un bean de jsifenlib (`new DocumentoElectronico(xml)`), le aplica `SifenTotalsHelper.applyIvaFix` y jsifenlib **regenera y firma** el XML. Si falla el parseo, lo reconstruye desde la factura.
- **Consecuencia clave para este plan:** si Gourmet imprime un KuDE con un QR (que incluye el `DigestValue`) y efact regenera el XML, el digest cambia y el QR impreso deja de valer. Hace falta un **camino nuevo en efact que firme el XML recibido sin regenerarlo**.

## 3. Diseño

### 3.1 Flujo
1. **Caja de Gourmet, sin internet:** arma el XML del DE (v150), con `dFecFirma` = momento de emisión; calcula CDC (44 dígitos + DV), el `DigestValue` (SHA-256 del `<DE>` canonicalizado con **exc-c14n** (xml-exc-c14n#), exactamente como lo calcula la firma XMLDSig *enveloped* que usa SIFEN) y el QR con el CSC. Imprime el KuDE. No necesita el certificado.
2. **Cola local:** el documento queda `PENDIENTE_ENVIO` en la base de Gourmet, con el XML exacto guardado (inmutable).
3. **Con conexión:** un sincronizador manda los pendientes a efact en lotes (hasta 50 DE del mismo tipo y RUC emisor y hasta 1000 KB comprimido, el tope de SIFEN por lote; ver FASE0). Límite duro: la SET rechaza un DE con `dFeEmiDE` de más de 720 h (30 días) antes del envío.
4. **efact:** autentica la cuenta de servicio, valida y **firma el XML tal cual** (inserta `<Signature>` y `gCamFuFD` si corresponde según el MT, sin tocar el `<DE>`), arma el `rLoteDE` y lo envía a SIFEN.
5. **Resultado:** efact avisa a Gourmet por webhook firmado (HMAC), que llega al servidor del local por `app.frc-gourmet.com`, y Gourmet además consulta `GET /lotes/{id}` como respaldo. Cada DE queda `APROBADO`, `APROBADO_CON_OBS` o `RECHAZADO`.
6. **Rechazo:** ver 3.4.

### 3.2 efact — lo que se construye (todo aditivo dentro de API v1)
- Scope nuevo `de:emitir` en las cuentas de servicio (`ApiKeyService`/`CuentaServicioService`).
- `POST /v1/integracion/lotes`: recibe `[{cdc, xml}]` de una empresa. Valida por cada DE:
  - XSD v150 del DE;
  - el RUC, el timbrado, el establecimiento y el punto de expedición pertenecen a la empresa de la cuenta y el timbrado está vigente;
  - el CDC del atributo `Id` coincide con el recalculado (incluye DV);
  - `dFecFirma` no tiene más de 72 h (configurable) y no está en el futuro (+10 min de tolerancia);
  - **el `DigestValue` recalculado por efact coincide con el que informa Gourmet** (campo `digest` en el pedido). Si no coincide, se rechaza antes de ir a la SET: es la alarma de que los dos lados no canonicalizan igual.
  - Responde `202` con `loteId` y el estado por CDC.
- **Idempotencia por CDC:** un CDC que ya existe con el mismo XML devuelve su estado actual y no se reenvía; con XML distinto, `409`.
- **Firma sin regenerar:** servicio nuevo `FirmaXmlCrudoService` que firma con el certificado de la empresa (`CertificadoService`) usando la utilidad de firma de jsifenlib (fork `GabFrank/rshk-jsifenlib`) o `javax.xml.crypto` directo, y un envío `recepcionLoteDE` que acepte XML ya firmado. Si el fork no lo permite, se agrega en el fork (nueva versión `0.2.4-frc.14`). **No pasa por `applyIvaFix` ni por la reconstrucción.** El camino actual del panel no cambia.
- `GET /v1/integracion/lotes/{id}`: estado del lote y de cada CDC, con código y mensaje de la SET.
- **Webhook:** URL y secreto por cuenta de servicio; evento `de.resultado` con `{cdc, estado, codigo, mensaje}`; firma `X-Efact-Signature` (HMAC-SHA256); reintentos con espera creciente durante 24 h; registro en auditoría.
- **Eventos:** `POST /v1/integracion/documentos/{cdc}/cancelar` (scope `de:eventos`), reutilizando `SifenEventoService`.
- **Auditoría:** cada lote recibido queda en `AuditLog` (cuenta, IP, CDC, resultado).
- Migraciones Flyway aditivas (columnas de origen/digest en el DE, tabla de webhooks y entregas).

### 3.3 Gourmet — lo que se construye
- **Generador del DE** (proceso principal de Electron, `electron/services/sifen/`): XML v150 de factura (más adelante, nota de crédito), CDC + DV, C14N + SHA-256, QR (`nVersion`, `Id`, `dFeEmiDE` en hex, receptor, totales, `DigestValue` en hex, `IdCSC`, `cHashQR` = SHA-256 de los parámetros + CSC). Librerías candidatas: `xml-c14n`/`xmldsigjs` (se elige en la implementación, con test de digest).
- **Numeración:** un **punto de expedición electrónico propio por caja** (no compartido entre PC), para que dos cajas sin conexión nunca generen el mismo número.
- **KuDE térmico (80 mm) y A4** con el QR, usando el diseñador de tickets (alpha.190) con variables nuevas (CDC, QR, leyenda de consulta).
- **Cola y sincronizador:** entidad `documento_electronico_envio` (estado, intentos, `loteId`, última respuesta); envío cada 5 min si hay conexión; reintentos; recibe webhook vía `app.frc-gourmet.com` y consulta de respaldo.
- **Pantalla de seguimiento** (Facturación → Electrónicas): pendientes, enviados, aprobados, rechazados; **alerta a las 48 h** de un DE sin enviar (el plazo es 72 h).
- **Configuración:** credenciales de la cuenta de servicio de efact cifradas en la base, nunca en el código.
- **Interruptor:** el tipo de facturación `ELECTRONICA` solo se habilita por timbrado; apagarlo vuelve a auto-impreso.

### 3.4 Rechazos (a definir con Gabriel antes de implementar la fase 2)
Un DE rechazado no tiene validez aunque el cliente tenga el KuDE. Propuesta: Gourmet lo marca `RECHAZADO`, muestra el motivo y ofrece **re-emitir con número nuevo** la misma venta (corregida), y deja registrado el KuDE anulado; si el cliente dio RUC, avisar para reemplazar el comprobante. Gabriel decide si además se notifica al cliente por WhatsApp/correo.

## 4. Fases y orden
| Fase | Qué | Repo | Entrega |
|---|---|---|---|
| 0 | Confirmar en el Manual Técnico vigente (v150) plazo de 72 h, uso de `dFecFirma` y tope por lote; habilitación de Bodega en el ambiente de test (Marangatu); CSC de test; certificado de Bodega cargado en el efact de test | — | Nota con citas del MT |
| 1 | API de emisión en efact (3.2) | frc-efact | PR a develop de efact, tests, prueba contra SIFEN test |
| 2 | Generador del DE + KuDE + cola en Gourmet (3.3) | frc-gourmet | PR a develop, alpha |
| 3 | Piloto en entorno de prueba: cobrar y facturar de verdad sin conexión y con conexión, con datos de Bodega en SIFEN test | ambos | Informe con capturas |
| 4 | Producción para Don Franco: timbrado electrónico propio, certificado de FRANCO EMPRENDIMIENTOS EAS, alta de la empresa y la cuenta de servicio en efact | — | OK de Gabriel |

## 5. Cómo se prueba
- **efact:** tests unitarios de validación (CDC, DV, XSD, digest, 72 h, idempotencia, 409), del HMAC del webhook y de que la firma **no altera el `<DE>`** (comparar C14N antes y después). Test de integración contra **SIFEN test** con un lote real de 2 DE de Bodega.
- **Gourmet:** tests golden: el mismo DE de ejemplo genera exactamente el mismo XML, CDC, digest y QR que efact/jsifenlib (vectores compartidos en `docs/sifen/vectores/`). Suites de lo tocado y `test:all` sin sumar fallas a las ~9 actuales de develop.
- **Regla del incidente alpha.159:** cobrar y facturar de verdad en el entorno de prueba (copia de Don Franco) en tres escenarios: con conexión, **sin conexión** (cable afuera, imprimir KuDE, reconectar y ver que se envía y se aprueba) y un **rechazo forzado** (dato inválido) para ver la pantalla y la re-emisión. Escanear el QR impreso con el celular y verlo en e-Kuatia.
- Capturas de cada pantalla al chat del propietario.

## 6. Riesgos y cómo se cubren
| Riesgo | Cobertura |
|---|---|
| XML distinto entre Gourmet (TS) y efact (Java): QR inválido | efact firma sin regenerar; compara el digest antes de enviar; vectores golden compartidos |
| Caja sin conexión más de 72 h | Alerta a las 48 h; envío manual desde otra PC/exportación del lote |
| Dos cajas con el mismo número | Punto de expedición propio por caja |
| Doble envío | Idempotencia por CDC en efact y estado en la cola de Gourmet |
| Rechazo con KuDE ya entregado | Flujo 3.4, decidido por Gabriel antes de la fase 2 |
| Fuga de credenciales | Certificado solo en efact (cifrado); cuenta de servicio con scope mínimo; secreto del webhook cifrado |
| Romper la emisión actual del panel de efact | Camino nuevo separado; el actual no se toca; tests de regresión del envío de lotes existente |
| Romper la venta en Gourmet | Interruptor por timbrado; el flujo pre-impreso/auto-impreso no cambia |

### 6.1 Observaciones de la auditoría del plan (02/12) y cómo se resuelven
- **`dFecFirma` declarada por Gourmet y firma real en efact:** es la pregunta n.º 1 de la fase 0. Si el MT o la prueba en SIFEN test exigen que la firma sea contemporánea a la emisión, **el diseño cambia a firma en la caja** (alternativa descartada en el borrador): el certificado iría a cada caja en un almacén cifrado y efact solo recibe, envía y consulta. En ese caso se vuelve a auditar el plan antes de la fase 1. **La fase 1 no arranca sin esta respuesta.**
- **Reloj de la PC:** Gourmet guarda la hora del servidor de la última sincronización y la deriva del reloj local. Con más de 5 min de diferencia bloquea la emisión electrónica y cae a auto-impreso con aviso. Al reconectar, efact rechaza un `dFecFirma` en el futuro o fuera de 72 h.
- **Pérdida de la cola local:** en Don Franco las cajas son clientes del **servidor local de Gourmet** (otra máquina), así que cada DE se guarda en la base del servidor en el momento de emitirlo, no solo en la PC de la caja. Además: copia en un archivo con hash en un segundo disco o pendrive del servidor, y, apenas hay internet, copia **fuera del local**: el DE sube a efact (que lo guarda al recibirlo, antes de enviarlo). `app.frc-gourmet.com` es el mismo servidor del local publicado por el túnel, así que no cuenta como copia externa. La ventana de riesgo es una falla del servidor local mientras no hay internet: queda cubierta por el segundo disco y, como último recurso, por el KuDE impreso, del que se puede reconstruir el XML porque todos los campos están en el ticket y en la venta. Hay una pantalla para reimportar desde el respaldo. Se prueba en el piloto apagando el servidor sin internet.
- **Puntos de expedición por caja:** en la fase 0 y la fase 4 se suma dar de alta ante la SET (Marangatu) un punto de expedición por caja con su rango. Gourmet avisa cuando le queda el 10 % del rango y bloquea la emisión electrónica al agotarse.
- **Rechazos y cancelación:** la decisión del flujo 3.4 pasa a la **fase 0** (antes de la fase 1). La cancelación por evento se usa solo dentro del plazo que admite SIFEN (se confirma en el MT; hoy se habla de 48 h desde la aprobación). Pasado ese plazo, la reversión va por **nota de crédito electrónica**, que se suma al alcance de la fase 2.
- **efact caído cerca de las 72 h:** runbook escrito en la fase 1 (`docs/runbooks/efact-caido.md` en frc-efact). A las 48 h, aviso urgente a Gabriel. Lo ejecuta Gabriel o Mr iMac en su iMac: restaura el contenedor de efact desde la imagen y el backup diario de su base en Hetzner (otro servidor de Hetzner o un VPS nuevo). El certificado **no se copia aparte**: viaja cifrado dentro de la base (`EncryptionService`), y la clave maestra está solo en la bóveda o en el gestor de Gabriel. La restauración se ensaya una vez en la fase 3, con tiempo objetivo de menos de 4 h. Gourmet no envía directo a SIFEN. Si igual vence el plazo, el DE se envía tarde, con la multa que corresponda según la norma.
- **Criterios de éxito del piloto (fase 3):** al menos 20 ventas en SIFEN test, todas aprobadas, cubriendo: con conexión, sin conexión, rechazo forzado y reemisión, IVA 10 %, 5 % y exento en la misma factura, cliente con RUC, consumidor final sin RUC, moneda guaraní, reloj desfasado (debe bloquear), rango del punto casi agotado (debe avisar), pérdida simulada de la caja (se recupera del servidor) y cancelación dentro del plazo. Los QR abren en e-Kuatia y no hay duplicados. Nota de crédito: en el piloto de la fase 2b.
- **Paso a producción (fase 4):** solo con el piloto completo, el OK de Gabriel y la primera semana **en paralelo**: una sola caja en electrónica y el resto en auto-impreso. **Rollback en producción:** desactivar el timbrado electrónico deja las cajas en el timbrado auto-impreso que sigue vigente (n.º 18715604, vence el 31/05/2027), cada uno con su propia numeración, sin conciliar números. Los DE ya aprobados siguen válidos: no se tocan y se siguen consultando en efact.
- **Bloqueo por reloj y vuelta a auto-impreso:** la fase 0 confirma que puede convivir un timbrado auto-impreso con uno electrónico en el mismo establecimiento. Si no se puede, el bloqueo deja la caja sin emitir hasta corregir la hora, y en ese caso no cae a auto-impreso.
- **Si cambia la firma (va a la caja):** el diseño de la API y de la cola no cambia. Solo se mueve dónde se firma. Se estima +1 semana en la fase 2 (almacén cifrado del certificado por caja) y la fase 1 se achica (efact no firma, solo recibe y envía). Se vuelve a auditar el plan.

### 6.2 Observaciones de la 3.ª auditoría (aprobada), aplicadas
- **DE de más de 72 h:** efact no lo descarta: lo guarda como `FUERA_DE_PLAZO` y responde así a Gourmet. Solo Gabriel lo libera para enviarlo tarde, con una acción en el panel de efact (con auditoría). Gourmet lo muestra en rojo en la pantalla de seguimiento.
- **Reversión con pendientes:** antes de desactivar el timbrado electrónico o de un revert, el sincronizador se mantiene activo hasta vaciar la cola. Desactivar el timbrado solo frena la emisión nueva, no el envío de lo pendiente. Un revert del PR exige la cola en cero, y se verifica en la pantalla.
- **CSC:** se guarda cifrado en la base del servidor (como la contraseña de la base, con keytar o la clave del servidor). Las cajas cliente no lo guardan: el QR se calcula en el servidor local. Solo lo ven los permisos de administración de facturación.
- **gCamFuFD:** lo arma Gourmet dentro del XML, porque tiene el CSC, con el mismo QR que imprime. efact no lo genera: solo valida que el QR sea coherente con el `DigestValue` y con los datos del DE (sin el CSC no puede validar `cHashQR`, y eso lo valida la SET).
- **Webhook:** la firma HMAC cubre `timestamp + cuerpo`, y Gourmet rechaza los avisos de más de 5 min o con un id de evento repetido. efact dispara el webhook recién cuando `consultaLoteDE` devuelve el resultado final; mientras tanto consulta con espera creciente (scheduler existente).
- **Si cambia el diseño de firma:** el plan vuelve a la etapa 1 (Plan) del ciclo y se le pide el OK de nuevo a Gabriel, no solo una nueva auditoría.

## 7. Cómo se vuelve atrás
- **efact:** los endpoints y scopes nuevos son aditivos; se apagan quitando `de:emitir` a la cuenta de servicio, o con revert del PR (migraciones aditivas, sin borrar datos).
- **Gourmet:** desactivar el timbrado electrónico vuelve a auto-impreso al instante; revert del PR; la tabla de la cola queda sin uso. Los DE ya aprobados en la SET no se tocan: se anulan con evento de cancelación dentro del plazo de SIFEN o, después, con nota de crédito electrónica.

## 8. Fuera de este plan
Comercial y la tienda online como clientes de efact (usarán la misma API cuando esté) y la nota de remisión. La nota de crédito electrónica entra como fase 2b (ver 6.1).
