# PLAN — Solicitudes del funcionario en la PWA (vale primero) y ficha completa

Fecha: 18/12/2026. Análisis previo: página Loom «analisis-solicitudes-pwa-gourmet».

## Problema
- Los funcionarios no usan la PWA: de 22 con usuario, solo 13 entraron alguna vez.
- Los vales (38 a 68 por mes, casi todos adelantos) los pide cada uno de palabra y administración los carga a mano.
- La ficha está incompleta: 0 con foto, 7 con dirección, 17 con teléfono, y no hay contacto de emergencia.
- No existe ningún flujo de solicitud del funcionario. El vale tiene el estado SOLICITADO, pero lo carga administración.

## Decisiones del propietario (18/12)
1. **Tope del vale:** un % del salario base, configurable, menos lo ya pedido en el mes.
2. **Aprueban** Gabriel, David o Camila. Aprobar solo autoriza: el pago se hace después, desde una caja del PdV o desde la caja mayor.
3. **Solo mensualeros:** `esJornalero=true` no puede pedir vale.
4. **Nombre y CI:** solo lectura si ya están cargados. Para corregirlos, el funcionario pide la corrección a RRHH.

## Alcance de este plan
Fase A es la ficha completa y Mi perfil. Fase B es el motor de solicitudes y el vale. Las dos van en **un solo PR**, porque la ficha es requisito del vale.

Fuera de alcance, cada uno con su plan propio más adelante:
- Vacaciones, día libre y permiso. El motor queda preparado para ellos.
- Estado de cuenta completo.
- Web Push.
- Inicio del funcionario rediseñado. En esta fase solo se suman accesos en el menú.

## Qué se cambia

### 1. Base de datos (una migración aditiva `<epoch-ms real>-SolicitudesFuncionario`, Postgres y SQLite)
- **Tabla `funcionario_ficha`**, 1:1 con funcionario. Todos sus campos son nullable:
  - `contacto_emergencia_nombre`, `contacto_emergencia_telefono`, `contacto_emergencia_parentesco`
  - `grupo_sanguineo`: lista cerrada A+, A-, B+, B-, AB+, AB-, O+, O-, NO_SABE
  - `condiciones_salud`: texto
  - `direccion_lat` y `direccion_lng` (decimal 10,7), `direccion_referencia`, `direccion_origen` (GPS, MAPA o LINK)
  - `ficha_verificada_por` y `ficha_verificada_en`
  - Va en tabla aparte de `personas` para que los datos de salud no viajen en los `find` de Persona que usa todo el sistema (clientes, proveedores).
- **Tabla `solicitudes_rrhh`:**
  - `id`, `tipo` (VALE; enum extensible), `funcionario_id`, `estado` (PENDIENTE, CONSULTA, APROBADA, RECHAZADA, CANCELADA)
  - `datos` (texto JSON con lo propio del tipo: monto, moneda_id, motivo_id, nota)
  - `respuesta`, `resuelto_por_id`, `resuelto_en`, `vale_id` (nullable), timestamps y created_by
  - Índice por (`funcionario_id`, `estado`) y por (`estado`, `tipo`).
- **Tabla `solicitud_mensajes`:** `solicitud_id`, `autor_usuario_id`, `texto`, `created_at`. Es el hilo de «contestar».
- ~~**`gastos_caja`:** suma la columna `vale_id`~~ (descartado en la implementación: ver «Pago del vale autorizado»).
- **Seed idempotente:**
  - En `configuraciones_rrhh`: `VALE_SOLICITUD_PORCENTAJE_MAX` (NUMBER, 50 por defecto) y `SOLICITUDES_ACTIVAS` (BOOLEAN, false). La función llega apagada.
  - Permisos nuevos:
    - `RRHH_SOLICITUD_PROPIA`, que se suma a COLABORADOR_DR y a los roles plantilla de empleados.
    - `RRHH_SOLICITUD_GESTIONAR`, que se asigna en la app a los usuarios de Gabriel, David y Camila.
    - `RRHH_FICHA_SALUD_VER`.

### 2. Backend
**Ficha: `electron/handlers/funcionario-ficha.handler.ts`.** El funcionario sale siempre de `funcionarioDeSesion`.
- `mi-ficha-get`: devuelve los datos de Persona y de la ficha, más `faltantes[]`.
- `mi-ficha-guardar`:
  - Teléfono, dirección y coordenadas, contacto de emergencia, grupo sanguíneo y salud.
  - Nombre, apellido y CI solo si están vacíos. Si ya tienen valor, se rechaza con `SOLO_RRHH`.
- `mi-ficha-foto`: base64 comprimido, carpeta `profile-images`, actualiza `Persona.imageUrl`.
- `mi-ficha-cedula`: crea un `FuncionarioDocumento` tipo CEDULA.
- `mi-ficha-pedir-correccion`: crea una notificación RRHH para los que gestionan, con el texto del funcionario.
- `ficha-get` y `ficha-guardar` (RRHH, permiso de funcionarios): `condiciones_salud` y `grupo_sanguineo` vuelven solo con `RRHH_FICHA_SALUD_VER`.
- `fichaFaltantes(f)`: función pura y testeable. Son obligatorios foto, nombre, apellido, CI, teléfono, lat/lng y contacto de emergencia (nombre y teléfono).

**Solicitudes: `electron/handlers/solicitudes-rrhh.handler.ts`.** Tiene un registro de tipos `{ validar, alAprobar }` para que vacaciones y los demás se sumen sin tocar el núcleo.
- `sol-mis-solicitudes`, `sol-crear`, `sol-cancelar` (solo la propia y en PENDIENTE o CONSULTA) y `sol-responder-consulta` (permiso PROPIA).
- `sol-crear` VALE rechaza en estos casos:
  - `SOLICITUDES_ACTIVAS=false`
  - Ficha con faltantes (devuelve la lista)
  - `esJornalero`
  - Funcionario inactivo
  - Monto ≤ 0
  - Más de una solicitud de vale PENDIENTE o CONSULTA a la vez
  - Monto > disponible
- **Disponible** = `salarioBase` × % − (vales del mes en SOLICITADO o CONFIRMADO, en la moneda del salario con `convertirMontoValeALiquidacion`) − (solicitudes PENDIENTE o CONSULTA).
  - «Del mes» se cuenta por la fecha del vale, mes calendario en hora de Asunción.
  - `sol-vale-disponible` lo devuelve para mostrarlo.
- `sol-bandeja` (GESTIONAR): filtros por estado, tipo y funcionario.
- `sol-consultar` (GESTIONAR, con texto obligatorio): pasa a CONSULTA y avisa.
- `sol-rechazar` (GESTIONAR, con motivo obligatorio): pasa a RECHAZADA y avisa.
- `sol-aprobar` (GESTIONAR), en una transacción:
  - Vuelve a validar el disponible.
  - Crea un `Vale` en estado **SOLICITADO** con `autorizadoPor` igual a quien aprueba, `esAdelanto=true` y el motivo, y lo enlaza con `vale_id`.
  - Pasa la solicitud a APROBADA y avisa.
  - No mueve plata.
- Concurrencia: el cambio de estado es un `UPDATE … WHERE estado IN (...)` y se controla `affected`. Así dos aprobadores no generan dos vales.

**Pago del vale autorizado:**
- **Caja mayor:** se usa `confirmar-vale` como está hoy (caja mayor o banco).
- **PdV (cambio en la implementación, 18/12):** el PdV **ya tenía** el pago de un vale SOLICITADO desde el cajón: `pagar-vale-caja` en `pdv-egresos.handler.ts` (permiso `PDV_PAGAR_VALE`, Utilitarios › «Vale», `EgresoCaja` tipo VALE que entra al cierre, UPDATE condicional contra el doble pago, gate de caja abierta y de dispositivo) y `anular-egreso-caja`, que devuelve el vale a SOLICITADO y bloquea si ya está DESCONTADO. Se reusa ese camino en vez de crear `pagar-vale-pdv` sobre `GastoCaja`: sin columna nueva ni un segundo tipo de pago de vale en el arqueo. Único cambio: `pagar-vale-caja` ya no pisa `autorizadoPor` si el vale venía autorizado (queda quien aprobó; el cajero queda en el egreso).
- Hay que verificar que la liquidación tome los vales CONFIRMADO sin movimiento de caja mayor, igual que hoy. Lleva prueba.

**Avisos:**
- Usan `NotificacionRrhh` con tipos nuevos SOLICITUD_NUEVA, SOLICITUD_CONSULTA y SOLICITUD_RESUELTA, con `usuarioDestino` y `claveDedupe`.
- Además, la solicitud nueva le avisa por WhatsApp a quienes la gestionan, por `notificacion.service`, si está configurado. Si falla, no frena nada.

### 3. PWA (`projects/mobile`)
- **Mi perfil (`/rrhh/mi-perfil`):**
  - Foto con `capture="user"` y compresión (`ftComprimirFoto`).
  - Nombre y CI de solo lectura, con un botón «Pedir corrección».
  - Teléfono y contacto de emergencia.
  - **Dirección:** botón «Estoy en mi casa: usar mi ubicación» (`navigator.geolocation`, como el fichaje) y un mapa Leaflet + OpenStreetMap para mover el pin. Leaflet se carga solo en esta página.
  - Campo «Pegar link de Google Maps»: lee `@lat,lng`, `q=lat,lng` o `!3d…!4d…` de los links largos. Para los links cortos avisa «abrí el link y copiá el largo» (sin resolver en el servidor).
  - Texto de referencia.
  - Grupo sanguíneo, salud y foto de la cédula, todos opcionales.
- **Mis solicitudes (`/rrhh/mis-solicitudes`):** lista con estados, el hilo de mensajes y el botón **Nueva solicitud de vale**.
  - El formulario muestra el disponible y lleva monto, motivo y nota.
  - Si la ficha está incompleta, lleva a Mi perfil y muestra qué falta.
- **Bandeja (`/rrhh/solicitudes`, GESTIONAR):** aprobar, rechazar o consultar con texto.
- **Menú:** «Mi perfil» y «Mis solicitudes» para quien tenga PROPIA; «Solicitudes» para quien tenga GESTIONAR. La campanita suma las solicitudes y se actualiza cada 60 s mientras la app está abierta.
- Se regenera `api-channel-map.generated.ts`.

### 4. Escritorio
- **RRHH › Solicitudes:** bandeja con filtros, detalle y las mismas acciones que en el celular.
- **Ficha del funcionario:** pestaña «Emergencia y salud» (salud solo con el permiso) y pestaña «Ubicación» con «Abrir en Google Maps». Botón «Marcar ficha verificada».
- **Vales:** los SOLICITADO que vienen de una solicitud se marcan con «Autorizado por X, pendiente de pago».
- **PdV:** se usa el diálogo existente de Utilitarios › «Vale» (pagar un vale pendiente del funcionario). No hace falta pantalla nueva.
- **Configuración RRHH:** el % máximo y el interruptor `SOLICITUDES_ACTIVAS`.

### 5. Documentación
- Sección nueva en la guía de la API (página `gourmet-api-guia`): canales `sol-*`, `mi-ficha-*` y `ficha-*` (el pago usa `pagar-vale-caja`, ya documentado).
- Skill `frc-gourmet-expert`.

## Pruebas
- **Unitarias (jest):**
  - `fichaFaltantes`.
  - Parser de links de Maps: largos, `q=`, `!3d!4d`, corto que se rechaza y basura.
  - `mi-ficha-guardar` no deja cambiar el nombre o la CI ya cargados.
  - `sol-crear`: interruptor apagado, ficha incompleta, jornalero, inactivo, monto mayor al disponible, cálculo del disponible con un vale en R$ y una solicitud pendiente, y dos pendientes.
  - Aprobar, rechazar y consultar, sin permiso y con doble aprobación concurrente (un solo vale).
  - `pagar-vale-caja` paga el vale autorizado una sola vez, conserva a quien lo autorizó y rechaza la caja cerrada.
  - `anular-egreso-caja` devuelve el vale a SOLICITADO, todavía autorizado.
  - Salud oculta sin permiso.
- **Migración:** `up`/`down`/`up` en la copia de Don Franco (Postgres) y en SQLite, sin tocar `gastos_caja`, `vales` ni `personas` existentes. El seed es idempotente.
- **De punta a punta en la copia de Don Franco, con capturas al propietario:**
  1. Un funcionario mensualero entra a la PWA, ve «completá tu ficha», carga foto, GPS y contacto, y pide un vale mayor al disponible (se rechaza) y otro válido.
  2. El aprobador lo consulta, el funcionario responde y el aprobador lo aprueba desde el celular.
  3. El vale queda SOLICITADO y autorizado.
  4. En el PdV con la caja abierta se paga, se cierra la caja y el arqueo cuadra al guaraní con el pago.
  5. Se paga otro vale desde la caja mayor (`confirmar-vale`).
  6. Se genera el borrador de liquidación y los dos vales se descuentan.
  7. Se anula el pago del PdV antes de liquidar y el vale vuelve a SOLICITADO.
- **Toca la caja del PdV (arqueo), no el cobro ni la factura.** La prueba de cierre de caja es obligatoria. La factura no se toca.
- `build`, `check` y `test:all` (3 suites en paralelo): sin fallas nuevas respecto de develop.

## Riesgos
- **Arqueo del PdV:** el pago es un `GastoCaja` común, igual que el jornal, y lo cubre la prueba de cierre.
- **Doble pago:** el vale sale de SOLICITADO por un `UPDATE` condicional. Si ya está CONFIRMADO, tanto `pagar-vale-pdv` como `confirmar-vale` fallan.
- **Datos de salud:** tabla aparte y permiso propio. No van en listados, reportes ni en la API general.
- **GPS:** necesita HTTPS (`app.frc-gourmet.com` lo es). En la red local sin HTTPS queda el mapa, el link o el texto.
- **Activación:** llega apagado (`SOLICITUDES_ACTIVAS=false`). Se prende cuando Gabriel lo decida y estén cargados los permisos de los aprobadores.
- **Adopción:** hacen falta usuarios para los mensualeros que no tienen (hoy 4 funcionarios activos sin usuario) y que los 9 que nunca entraron cambien la clave. Es tarea de administración, fuera del código.

## Cómo se vuelve atrás
- Apagar `SOLICITUDES_ACTIVAS`: no se crean más solicitudes. Los vales ya autorizados se siguen pagando o anulando desde Vales, como hoy.
- Revertir el PR: la migración es aditiva y su `down` borra las tablas y la columna nuevas. Antes de un `down`, exportar `solicitudes_rrhh`, `funcionario_ficha` y los `gastos_caja` con `vale_id`.
- Antes de instalar la alpha en Don Franco, respaldo JSON de `vales` y `gastos_caja`.

## Estimado
6 a 8 días de trabajo: fase A en 3 días y fase B en 4 a 5 días. Un solo PR, que se mergea con el OK del propietario.

## Observaciones de la auditoría (18/12, aprobada) — se aplican al implementar
- **Separación de funciones:** nadie aprueba, rechaza ni consulta su propia solicitud (`sol-aprobar` compara el funcionario de la solicitud con el de la sesión → `PROPIA_NO`). Lleva prueba.
- **Nombre y CI cargados por el funcionario:** CI solo dígitos (5 a 9) y única entre Personas activas; si choca con otra Persona → `CI_DUPLICADA`, RRHH resuelve. Quedan «sin verificar» hasta que RRHH marque la ficha verificada (no bloquea el vale; sí se ve en la bandeja).
- **Ficha obligatoria y adelanto:** es decisión explícita del propietario. Mitigación: el interruptor se prende recién cuando RRHH haya avisado al equipo; administración sigue pudiendo cargar vales a mano como hoy (la app no reemplaza el canal actual). Texto de consentimiento en Mi perfil: para qué se usa cada dato (contacto de emergencia, ubicación para emergencias y logística, salud solo para emergencias) y quién lo ve.
- **Columnas:** `vales.autorizado_por_id` ya existe (verificado en producción); la migración solo suma `gastos_caja.vale_id`. Nombre real de la migración con epoch-ms al implementar. `down` en SQLite: se reconstruye `gastos_caja` con el patrón de tabla temporal de las migraciones existentes; se prueba `up/down/up` en SQLite con filas de gastos y se compara el conteo y la suma antes y después.
- **Apagar el interruptor:** solo bloquea crear; las PENDIENTE/CONSULTA abiertas se siguen pudiendo resolver o cancelar. Revertir el PR con vales ya pagados por PdV: los `GastoCaja` quedan como gastos normales (el arqueo no cambia); el vínculo con el vale se conserva en la exportación y el vale ya está CONFIRMADO, así que se descuenta igual en la liquidación.
- **Fotos:** perfil en `profile-images` y cédula en `funcionario-documentos`, servidas por `/api/files` con el token de sesión; la cédula solo la ven el propio funcionario y quien tenga permiso de funcionarios.
- **Tamaño del PR:** commits separados por fase (A ficha, B motor, C PdV) dentro del mismo PR para revisar por partes.
