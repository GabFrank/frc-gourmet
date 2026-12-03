# Fase 0 — Facturación electrónica (avance del 02/12/2026)

Sin código de producción. Verificaciones para el plan `PLAN-facturacion-electronica-efact.md`.

## 1. Confirmado

| Tema | Resultado | Fuente |
|---|---|---|
| Digest sin certificado | **Confirmado con datos reales.** En 3 DE de Bodega aprobados por la SET (factura, nota de crédito y factura en USD; timbrado 18270044, est. 001, punto 002), el `DigestValue` se reproduce exacto con SHA-256 del `<DE>` canonicalizado con **exc-c14n**, sin el certificado. | `frc-efact/docs/sifen/ejemplo_de_aprobado.xml`, `ejemplo_nota_credito.xml`, `ejemplo_de_moneda_extranjera.xml`; script `/estacion/notas/fe-verificar-digest.py` |
| Algoritmos de firma | `xml-exc-c14n#` + `enveloped-signature`, `rsa-sha256`, digest `sha256`, `Reference URI="#<CDC>"` | Los mismos XML |
| Dónde va el QR | `gCamFuFD/dCarQR` es hermano de `<DE>` y `<Signature>` dentro de `rDE` (orden: `dVerFor`, `DE`, `Signature`, `gCamFuFD`). **No entra en el digest ni en la firma**: Gourmet lo arma y efact lo conserva sin tocar el DE. | Los mismos XML |
| QR | Lleva `DigestValue` en hex de su base64, `dFeEmiDE` en hex, `IdCSC` y `cHashQR`. El digest del QR impreso es el del `<DE>`. | Los mismos XML |
| Plazo de envío | 72 h corridas **desde `dFecFirma`** (MT v150, 6.2 y 6.2.1; definición del campo A001). Después es transmisión extemporánea, con sanción y **no rechazo** (MT v141). | Manual Técnico v150 (DNIT) |
| Cancelación | Hasta 48 h después de la aprobación. Inutilización de números sin usar: hasta 360 h. | MT v150 6.2.1 |
| Validaciones de fecha del DE | `dFecFirma` (A004): solo se rechaza si es **posterior a la hora de SIFEN** (1004, R); si la transmisión pasa el plazo desde la firma, **1005 «Aprobado con observación (extemporaneidad)»**. El certificado tiene que estar vigente en `dFecFirma`. `dFeEmiDE` (D002): rechazo si es **anterior a la transmisión en más de 720 h** (1150) o **posterior en más de 120 h** (1151). **No hay ninguna validación que compare `dFecFirma` con `dFeEmiDE`.** | MT v150 (PDF oficial de dnit.gov.py, leído el 02/12), tabla de validaciones A y D |
| Lote (recibe-lote) | Hasta **50 DE**, todos del **mismo tipo** y del **mismo RUC emisor**, firmados; mensaje comprimido (.zip) de hasta **1000 KB**. Si no, «Lote no encolado» (0301). Bloqueo del RUC de 10 a 60 min por: lote vacío o inválido, el mismo CDC dos veces en un lote, reenviar un CDC que sigue en procesamiento o reenviar el mismo lote. Consultar el resultado desde los 10 min y cada 10 min o más; sin respuesta al envío, se consulta el lote por un CDC. Eventos: lotes de hasta 15. | MT v150 9.2.1 y sección de eventos; «Guía de Mejores Prácticas para la Gestión del Envío de DE» (DNIT, 2024) |
| Notas técnicas | Las NT 018 a 027 (la última, de 2026) no cambian nada de lo anterior: ninguna toca plazos, lotes ni A004/D002. | dnit.gov.py, documentación técnica |

**Ajuste al plan:** donde dice «C14N», es **exc-c14n** (ya corregido). Lo que se pase de 72 h se manda igual, como extemporáneo y con autorización de Gabriel: es lo que el plan ya prevé con `FUERA_DE_PLAZO`. El **límite duro** es otro: a las **720 h (30 días) desde `dFeEmiDE`** la SET rechaza (1150) y hace falta un trámite administrativo; efact tiene que alertar mucho antes. El armado de lotes de efact agrupa por **RUC emisor y tipo de DE**, corta en 50 o 1000 KB comprimido, nunca reenvía un CDC con lote en proceso y consulta el resultado a los 10 min.

## 2. Sigue abierto (no se puede cerrar sin SIFEN test)
- **Probar en SIFEN test la firma posterior a `dFecFirma`.** Según el MT no debería haber problema: la firma XMLDSig no lleva hora, la SET solo valida el `dFecFirma` declarado (no adelantado, certificado vigente en ese momento) y el plazo de 72 h. Falta confirmarlo con un DE real en test (`dFecFirma` de hace unas horas, firmado ahora → aprobado). Necesita la habilitación de Bodega en test y su certificado en el efact de test.
- **Decisiones de Gabriel:** el flujo de rechazo (3.4), los puntos de expedición por caja ante la SET y si conviven el timbrado auto-impreso y el electrónico en el mismo establecimiento.
