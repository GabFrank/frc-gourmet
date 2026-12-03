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
1. **Caja de Gourmet, sin internet:** arma el XML del DE (v150), con `dFecFirma` = momento de emisión; calcula CDC (44 dígitos + DV), el `DigestValue` (SHA-256 del `<DE>` canonicalizado C14N, exactamente como lo calcula XMLDSig *enveloped*) y el QR con el CSC. Imprime el KuDE. No necesita el certificado.
2. **Cola local:** el documento queda `PENDIENTE_ENVIO` en la base de Gourmet, con el XML exacto guardado (inmutable).
3. **Con conexión:** un sincronizador manda los pendientes a efact en lotes (hasta 50 DE, el tope de SIFEN por lote).
4. **efact:** autentica la cuenta de servicio, valida y **firma el XML tal cual** (inserta `<Signature>` y `gCamFuFD` si corresponde según el MT, sin tocar el `<DE>`), arma el `rLoteDE` y lo envía a SIFEN.
5. **Resultado:** efact avisa a Gourmet por webhook firmado (HMAC) y Gourmet además consulta `GET /lotes/{id}` como respaldo. Cada DE queda `APROBADO`, `APROBADO_CON_OBS` o `RECHAZADO`.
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
- **Pérdida de la cola local:** cada DE se escribe en la base y además en un archivo firmado por hash en una carpeta de respaldo (otra unidad o carpeta sincronizada que se configura). Con conexión, el respaldo se replica en el servidor de Gourmet (`app.frc-gourmet.com`) apenas se emite, aunque efact todavía no lo haya recibido. Hay una pantalla para reimportar desde el respaldo.
- **Puntos de expedición por caja:** en la fase 0 y la fase 4 se suma dar de alta ante la SET (Marangatu) un punto de expedición por caja con su rango. Gourmet avisa cuando le queda el 10 % del rango y bloquea la emisión electrónica al agotarse.
- **Rechazos y cancelación:** la decisión del flujo 3.4 pasa a la **fase 0** (antes de la fase 1). La cancelación por evento se usa solo dentro del plazo que admite SIFEN (se confirma en el MT; hoy se habla de 48 h desde la aprobación). Pasado ese plazo, la reversión va por **nota de crédito electrónica**, que se suma al alcance de la fase 2.
- **efact caído cerca de las 72 h:** runbook: a las 48 h, aviso urgente al propietario y al CEO; si efact sigue sin responder, se levanta efact en otro servidor (Mr iMac) con la misma base de respaldo. Gourmet no envía directo a SIFEN. Si la SET rechaza por plazo vencido, se aplica la sanción prevista y el DE se reemite según el MT.
- **Criterios de éxito del piloto (fase 3):** 20 ventas facturadas en los tres escenarios, todas aprobadas en SIFEN test; los QR escaneados abren en e-Kuatia; ningún DE duplicado; el rechazo forzado se reemite bien.

## 7. Cómo se vuelve atrás
- **efact:** los endpoints y scopes nuevos son aditivos; se apagan quitando `de:emitir` a la cuenta de servicio, o con revert del PR (migraciones aditivas, sin borrar datos).
- **Gourmet:** desactivar el timbrado electrónico vuelve a auto-impreso al instante; revert del PR; la tabla de la cola queda sin uso. Los DE ya aprobados en la SET no se tocan (solo se anulan con evento de cancelación).

## 8. Fuera de este plan
Comercial y la tienda online como clientes de efact (usarán la misma API cuando esté), nota de remisión, y nota de crédito electrónica (fase posterior, mismo camino).
