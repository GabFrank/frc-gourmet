# PLAN — Red de convenios: latido de conexión automático (#421)

## Problema (producción, 29/12/2026)
En Don Franco no se pudo cobrar a crédito por convenio a Mauro Rivas (cliente 431, vinculado a Bodega, par 1).
`gateCreditoRed` (electron/services/red/red-venta.service.ts) exige `parConectado`: un envío `ENVIADO` al par
o un mensaje recibido de él en los últimos 5 min (`VENTANA_CONEXION_MS`). Nada genera ese contacto solo: el
PING sale únicamente con el botón «Probar conexión». En producción el último contacto con Bodega fue a las
12:10, así que cualquier venta a crédito por convenio en un rato tranquilo da «Sin conexión con …».

## Qué se cambia
1. **`latidoConexion(ds, transporte, ahora)`** nuevo en `red-venta.service.ts`, junto a `parConectado`:
   - Para cada empresa par **activa**: si el último contacto (envío ENVIADO o recibido) tiene más de
     `LATIDO_CADA_MS` (2 min), manda un PING **directo** con el transporte, sin pasar por la bandeja.
   - Si responde OK/DUPLICADO, registra el contacto en una sola fila PING `ENVIADO` por par (actualiza
     `enviado_en` de la última fila de latido; si no hay, la inserta). Así `parConectado` no cambia y la tabla
     `red_envios` no crece con un PING cada 2 minutos.
   - Si falla, no registra nada y no deja filas en ERROR ni PENDIENTE: no traba la bandeja ni el gate más allá de
     lo que corresponde (a los 5 min sin contacto el gate rechaza, que es lo correcto si el par está caído).
   - Tras un fallo, ese par no se vuelve a probar antes de 60 s (`LATIDO_ESPERA_FALLO_MS`), y el log avisa una vez al
     empezar a fallar y otra al recuperarse (observaciones de la auditoría).
   - Los errores por par se atrapan uno por uno (un par caído no frena al otro) y se loguean sin la clave.
2. **Worker** (`red-convenios.worker.ts`): en cada pasada (cada 30 s, solo en el proceso servidor y con la red
   encendida) llama a `latidoConexion` antes de `procesarBandeja`.
   Con pasadas cada 30 s y latido a los 2 min, el contacto nunca pasa de ~2,5 min: queda margen dentro de los 5.
3. No cambia el gate, los límites, la bandeja ni el contrato con Comercial (el PING ya existe y Comercial lo
   acepta: lo usamos el 29/12 a las 10:05). Cada latido va con uuid nuevo: Comercial registra ~720 PING por día
   por par en su tabla de recibidos (dato chico; si molesta, se ajusta del lado de Comercial).

## Pruebas
- `test:red-convenios-venta` (e2e con dos instalaciones reales por /graphql), casos nuevos:
  - sin contacto: el gate rechaza; tras `latidoConexion` con transporte OK, pasa;
  - un segundo latido dentro de los 2 min no manda nada; pasado el plazo, manda y **no** agrega filas (1 sola por par);
  - transporte que falla: no deja filas PENDIENTE/ERROR y el gate sigue rechazando;
  - par inactiva: no se le manda latido.
- Suites de red (`base`, `venta`, `vinculo`, `cierre`), `build`, `check` y `test:all` (no sumar fallas a la línea base).
- **Cobro real**: en la copia local de Don Franco (donfranco_copia) con la app en modo servidor no hay un par
  Comercial real al que llegar; la prueba de cobro a crédito por convenio se hace con el e2e (gate + alta en el
  cobro con entrega real entre dos instalaciones). Si no se puede cobrar desde la UI, se declara en las pruebas.

## Riesgos
- Tráfico: 1 POST cada 2 min por par (2 pares) solo en ratos sin movimiento. Despreciable.
- Si el par está caído, cada pasada intenta un PING de 5 s de tope: el worker tarda hasta 10 s más por pasada; no
  bloquea la caja (corre en el worker, no en el cobro).
- Un PING que responde OK con la clave revocada no puede pasar: la par respondería error y no se registra.

## Vuelta atrás
Revertir el PR (squash) en develop: vuelve el comportamiento actual (contacto solo con el botón). No hay migración
ni datos que deshacer; la fila de latido es un PING ENVIADO como los manuales.

## Mientras tanto
Workaround operativo: «Probar conexión» en la empresa par y cobrar dentro de los 5 minutos.
