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

**Ajuste al plan:** donde dice «C14N», es **exc-c14n** (ya corregido). Lo que se pase de 72 h se manda igual, como extemporáneo y con autorización de Gabriel: es lo que el plan ya prevé con `FUERA_DE_PLAZO`.

## 2. Sigue abierto (no se puede cerrar sin SIFEN test)
- **Si se puede firmar después de `dFecFirma`.** La firma XMLDSig no lleva hora de firma, así que la SET solo ve el `dFecFirma` declarado. Hay que probar en SIFEN test un DE con `dFecFirma` de hace X horas, firmado ahora: que sea aprobado, y si la SET exige que el certificado estuviera vigente en ese momento. Necesita la habilitación de Bodega en test y su certificado en el efact de test.
- Tope de DE por lote (se habla de 50) y validaciones de `dFecFirma` frente a `dFeEmiDE`: leer el MT oficial completo. El PDF de dnit.gov.py está bloqueado por la red de la estación y hay que pedir permiso.
- **Decisiones de Gabriel:** el flujo de rechazo (3.4), los puntos de expedición por caja ante la SET y si conviven el timbrado auto-impreso y el electrónico en el mismo establecimiento.
