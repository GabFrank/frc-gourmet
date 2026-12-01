# Manual de pruebas — POS integrado (cobrar mandando el monto al POS)

Qué se prueba: que la caja le mande el monto al POS por la red, que el cobro aprobado cree solo
la línea de pago, y que nada se cobre dos veces ni se pierda cuando el POS no contesta.

## Preparación

Se puede probar **sin el aparato**, con el simulador:

```bash
npm run pos:simulador -- --dialecto feitian --puerto 9000 --demora 4000
```

La demora (ms) simula el tiempo que el cliente tarda en pasar la tarjeta. Mientras corre, escribir
en esa terminal un modo y Enter cambia cómo responde: `aprobar`, `rechazar`, `rechazar200`,
`ocupado`, `colgar` (no responde nunca), `cortar` (corta la conexión), `jsonRoto`.

La app tiene que estar **sin empaquetar** (`npm start`): sólo así acepta `127.0.0.1` como IP del POS.

1. **Bancos → Máquinas POS → Nueva** (o editar una). En «Cobro integrado»:
   - Integración: **Dinelco · API Feitian**.
   - IP: `127.0.0.1`, puerto `9000`.
   - Caja donde se preselecciona: la PC de caja en la que vas a probar.
   - Código de barras: `POS0001`.
   - **Probar conexión** → «Conectado».
   - Guardar.
2. **Configuración → Formas de pago**: la forma TARJETA tiene que tener esta máquina vinculada.
3. Abrí una caja en esa PC.

Con el POS real: misma configuración con la IP fija del aparato y la app de integración abierta
en el POS.

## Casos

### 1. Cobro aprobado (camino feliz)
1. Venta con un producto → Cobrar (F1) → forma **TARJETA**.
2. **Esperado:** la máquina de esta caja aparece ya elegida, con el ícono de «cobra por sistema».
3. El botón de agregar muestra el ícono de caja registradora («Cobrar en DINELCO…»). Enter.
4. **Esperado:** abre «Cobrar en …» con el monto, conecta, y ofrece las operaciones: Tarjeta,
   Tarjeta en cuotas, QR, QR crédito, QR débito (SIP), PIX, QR Argentina, billeteras, SPI, Canje de
   puntos. **No** ofrece «Adelanto de efectivo».
5. Tarjeta → Cobrar. **Esperado:** «Pedile al cliente que pase…» con los segundos corriendo; a
   los 4 s, **APROBADO** con VISA ****1005 y la autorización; el diálogo se cierra solo.
6. **Esperado:** la línea de pago tiene el monto exacto y la observación «POS · VISA · ****1005 ·
   AUT … · REF …». Finalizar la venta funciona.
7. **Bancos → Cobros con POS**: el cobro figura **APROBADO**, con su venta. «Ver detalle» muestra
   los dos intercambios con el POS, y el nombre del titular aparece **sólo con la inicial**.

### 2. Rechazo
1. En el simulador: `rechazar` + Enter. Cobrar con tarjeta.
2. **Esperado:** «No se cobró — TRANSACCION INVALIDA» y botón Reintentar; la venta no tiene línea.
3. Simulador en `rechazar200` → **Esperado:** «No se cobró — FONDOS INSUFICIENTES».

### 3. El POS no contesta después de pasar la tarjeta (lo más importante)
1. Simulador en `colgar`. Cobrar con tarjeta.
2. **Esperado:** después del tiempo de espera, «El POS no confirmó el resultado — puede haber
   cobrado», con Consultar resultado, Declarar sin cobro y Dejar pendiente.
3. Dejar pendiente. Intentar cargar **efectivo** en esa venta → **Esperado:** rechazado: «Hay un
   cobro con POS sin respuesta en esta venta…».
4. Intentar **Finalizar** → **Esperado:** rechazado con el mismo mensaje.
5. Desde **otra venta**, cobrar con el mismo POS → **Esperado:** «El POS está ocupado con otro cobro».
6. Volver al cobro de la primera venta → **Esperado:** aviso «Cobro en … sin respuesta» con
   «Ver cobro». Abrirlo: el monto mostrado es el del cobro original (no el del campo Valor).
7. Simulador en `aprobar`. **Consultar resultado** → **Esperado:** APROBADO (Dinelco reenvía el
   paso 2 y el POS devuelve el resultado) y se crea la línea. Ahora finalizar funciona.

### 4. Declarar sin cobro
1. Repetir 3.1–3.2. «Declarar sin cobro» con un **cajero** → **Esperado:** «Necesitás el permiso
   Resolver cobros con POS».
2. Con un supervisor (GERENTE): sin escribir el motivo, el botón Confirmar está deshabilitado.
   Escribir el motivo y confirmar → **Esperado:** el cobro queda «Declarado sin cobro» y el POS
   se libera (otra venta puede cobrar).
3. Con el simulador en `ocupado` al declarar → **Esperado:** «El POS no responde o sigue
   ocupado…» y recién ahí aparece la casilla «verifiqué en el aparato que no cobró».

### 5. Cerrar la app en medio del cobro
1. Simulador con `--demora 30000`. Cobrar con tarjeta y, mientras espera, **cerrar la app**.
2. Volver a abrirla y esperar **8 minutos** (por si hay otra PC con la misma base, sólo se
   recupera lo que lleva ese tiempo quieto).
3. **Esperado:** en Cobros con POS el cobro aparece SIN RESPUESTA si había salido el paso 2, o SIN
   COBRO si se cortó leyendo la tarjeta. Nunca queda «en curso» para siempre.

### 6. Escanear el POS
1. En el cobro, botón del lector junto a «Maquina POS». Escanear (o tipear) `pos0001` + Enter.
2. **Esperado:** elige esa máquina; si la forma de pago actual no la usa, cambia a una que sí.
3. Un código inexistente → **Esperado:** «Ninguna máquina POS activa tiene el código …».

### 7. Quitar una línea cobrada con POS
1. Con una línea POS cargada, un **cajero** la quita → **Esperado:** confirma, y luego «Quitar un
   cobro con POS lo tiene que hacer un supervisor».
2. Un **supervisor** la quita → **Esperado:** la línea sale y aparece arriba «Cobro aprobado en …
   sin registrar en la venta» con «Registrar en esta venta». En Cobros con POS figura **SIN
   REGISTRAR** (borde doble).
3. «Registrar en esta venta» → vuelve la línea.
4. Editar el valor de una línea POS o duplicarla → **Esperado:** no se permite.

### 8. Cobro en otra moneda
1. En el cobro elegí USD con un valor (ej. 10). Cobrar en POS.
2. **Esperado:** el diálogo muestra el monto en ₲ convertido con la cotización y «= 10 US$».
3. Sin cotización de USD cargada → **Esperado:** «No hay cotización de … para cobrar en el POS».

### 9. Carga a mano si el POS se cae
1. Detener el simulador (Ctrl+C). Cobrar en POS.
2. **Esperado:** «El POS no responde» con Reintentar y **Cargar a mano**.
3. Cargar a mano → **Esperado:** se crea la línea de siempre, marcada «CARGA MANUAL POS».
4. Con la máquina configurada **sin** «permitir cargar a mano»: **no** aparece el botón.
5. Sin que el POS haya fallado (simulador andando), intentar cargar a mano por otra vía → el
   sistema la rechaza: sólo se permite si el POS no respondió en los últimos 15 minutos.

### 10. Anular
1. Con un cobro SIN REGISTRAR (caso 7.2), en Cobros con POS → menú → «Registrar anulación pedida»
   (Dinelco no anula por sistema). **Esperado:** pide motivo y queda «ANULACIÓN PEDIDA».
2. Con una máquina Bancard (simulador `--dialecto bancard --puerto 3000`): «Anular en el POS» →
   **Esperado:** ANULADO.
3. Un cobro con línea activa → **Esperado:** no ofrece anular (primero hay que quitar la línea).

### 11. Cierre de caja
1. Dejar un cobro sin respuesta o sin registrar y hacer el cierre de esa caja.
2. **Esperado:** en el conteo de cierre aparece el aviso amarillo con la cantidad y «Resolvelos en
   Bancos → Cobros con POS». **El cierre no se bloquea.**

### 12. Seguridad del ABM
1. Máquina con IP `8.8.8.8` o `169.254.169.254` → **Esperado:** no se guarda («El POS tiene que
   estar en la red local» / «link-local»).
2. Editar sólo el nombre de una máquina integrada → la integración (IP, puerto) se conserva.
3. Dos máquinas con el mismo código de barras → **Esperado:** «El código ya es de la máquina …».

## Sin probar contra el aparato real

- **Dinelco**: todo el dialecto sale del manual 1.0.6. El POS de prueba (F20) todavía no está en la
  red local. Al tenerlo, correr primero el laboratorio (`frc-cicd/integracion-pos-api/lab/pos-lab.mjs`).
- **Bancard**: aprobación, consulta, anulación y QR no se vieron funcionar (las tarjetas de prueba
  no aprobaban).
- **Consulta de Bancard (casos 3.7 con Bancard)**: busca por monto; lo que encuentra lo tiene que
  confirmar un supervisor con «Es este cobro».
