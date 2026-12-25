# PLAN — Gourmet Nube, fase 0: consulta con el local apagado + bandeja de pedidos remotos (vales) — v2

24/12/2026 · Base: análisis «analisis-gourmet-nube-offline-multisucursal» (opción 5). Decisión de Gabriel (24/12 18:21): la nube va en la **misma VM de Loom**. v2 corrige la auditoría del 24/12 (copia vs bandeja, conectividad, seguridad, idempotencia, permisos, vuelta atrás, versiones, recursos).

## 1. Problema
Todo acceso remoto entra a la PC del local por Cloudflare tunnel. Con la PC apagada o sin internet (24/12: HTTP 530 todo el día) no se ven ventas ni se carga un vale.

## 2. Objetivo (y lo que NO hace)
- A. **Gourmet Nube de solo lectura** en la VM de Loom con una copia de la base de Don Franco cada 10 min (ventas, cajas, reportes, RRHH, vales), con aviso «datos al HH:MM».
- B. **Bandeja de pedidos remotos**: en la nube se pide un vale; el local lo trae cuando está prendido y lo crea como **SOLICITADO** (estado que ya usa `create-vale`): la confirmación y la salida de plata siguen haciéndose en el local, como hoy. Así un vale remoto nunca mueve caja ni banco solo.
- NO hace: vender/editar desde la nube, multisucursal, cambio de IDs (fases 1-2).

## 3. Diseño
### 3.0 Paso previo obligatorio (bloqueante, antes de programar)
- Con la sesión de la VM de Loom: verificar por qué ruta llega hoy el conector gourmet-donfranco a la base (Headscale/Tailscale o túnel TCP de Cloudflare) y medir tamaño de la base y tiempo de `pg_dump` por esa ruta. Si la base no es alcanzable desde la VM por la malla, se agrega el nodo del servidor del local a la malla Headscale (ya usada en FRC) con ACL que solo permite VM → local:5432. Resultado anotado en el plan antes de la etapa 2.
### 3.1 Conectividad y usuarios (explícito)
- Copia: **la VM inicia la conexión** al Postgres del local por la malla Headscale (WireGuard, cifrada). No se abre ningún puerto a internet en el local.
- Usuario nuevo `nube_copia` en el Postgres del local: solo `SELECT` en el schema public, `CONNECTION LIMIT 2`, `pg_hba` solo desde la IP de malla de la VM. Lo crea un `base_escribir` con passkey de Gabriel (OK explícito), con respaldo previo de roles. No se reutiliza `loom_escritura`.
- Bandeja: **el worker del local inicia la conexión** HTTPS a `nube.frc-gourmet.com` (sale del local; no entra nada).
### 3.2 Bases en la nube (corrige copia vs bandeja)
- Un Postgres en la VM con **tres bases**: `copia_a`, `copia_b` (copias alternadas, rol `nube_lectura` solo SELECT) y `nube_bandeja` (rol `nube_app` con escritura; tablas `pedido_remoto`, `nube_estado`, `nube_auditoria`).
- Gourmet en modo nube abre **dos DataSource TypeORM**: el principal, de solo lectura, a la copia activa; y uno chico, `bandeja`, a `nube_bandeja`. No hay consultas entre bases.
- Ciclo de copia (cada 10 min, job en la VM): `pg_dump -Fc` del local → `pg_restore` a la copia **inactiva** (DROP + CREATE de esa base, sin conexiones porque nadie la usa) → verificación (conteos de tablas clave y última migración) → `nube_estado.copia_activa` = nueva. La app lee ese puntero cada 30 s y, si cambió, abre un pool nuevo y cierra el viejo cuando terminan sus consultas. **No se usa RENAME DATABASE.** Si el dump o la verificación fallan, sigue la copia anterior y se registra el error.
- Réplica lógica: **descartada en fase 0** (exige tocar `wal_level`, reiniciar el Postgres del local y deja un slot que puede llenar el disco). Se revisa solo si el dump no entra en 2 min.
### 3.3 Seguridad de los datos en la VM
- **Fuera de la copia** (`--exclude-table-data`, mantenido por una prueba que escanea las entidades y falla si una columna tipo token, secret, password o clave no está cubierta): refresh_token, device_auth_code, password_reset_token, customer_refresh_token, tarjeta_guardada, cuentas y credenciales de pagos online, configuración de email/notificaciones, configuración de la tienda y del tótem con claves, credenciales de la red de convenios y música. **Salud del funcionario** (ficha del PR #407) también excluida. Los hashes de contraseña de `usuario` se mantienen para el login (bcrypt).
- **Acceso doble**: Cloudflare Access delante de `nube.frc-gourmet.com` (solo los emails que Gabriel autorice, con código por correo) **y** el login de Gourmet. Sin Access no se publica.
- Contenedores en una red Docker propia, sin acceso desde las estaciones de los bots (lo verifica la sesión de la VM con una prueba de conexión fallida desde una estación). Volumen de datos en carpeta cifrada (gocryptfs/LUKS de la VM) con permisos 700. Los dumps viajan por WireGuard y se borran tras restaurar.
- Registro de auditoría de cada login y cada pedido en `nube_auditoria`.
### 3.4 Modo `cloud-readonly`
- Mismo código. El router RPC solo deja pasar la lista blanca de lecturas y los métodos de la bandeja; prueba que recorre todos los métodos registrados y falla si uno sin clasificar no queda bloqueado. Rol de base de solo lectura como segunda barrera.
- Workers de escritura apagados en ese modo (disciplina, red de convenios, avisos, música, tienda/pagos online, email), con prueba.
- Headless: Electron + xvfb en Docker (camino corto; servidor sin Electron = fase 1).
### 3.5 Versiones (local y nube iguales)
- CI publica la imagen Docker de cada release. Un job en la VM actualiza el contenedor de la nube **al publicarse la release**, antes de que el local la instale (el local se actualiza recién al reiniciar la app).
- Cada ciclo compara la última migración de la copia con la de la imagen: si la copia es más nueva (local actualizado y la nube no), **no se activa** esa copia, se mantiene la anterior, la barra dice «nube desactualizada» y me llega la alerta. Si la copia es más vieja (local todavía no instaló), la app nube trabaja en modo compatible: solo lecturas, sin tablas nuevas.
### 3.6 Bandeja de pedidos remotos
- `pedido_remoto(uuid PK, tipo='VALE', payload jsonb validado con esquema, pedido_por_usuario_id, estado PENDIENTE|TOMADO|APLICADO|RECHAZADO|CANCELADO, vale_id, motivo, intentos, timestamps)`.
- Local: `pedidos-remotos.worker.ts` (patrón del worker de red de convenios; solo en modo server, apagado por defecto con interruptor). Cada 30 s trae pendientes con token de dispositivo propio.
- **Idempotencia en una sola transacción local**: se refactoriza el cuerpo de `create-vale` a `crearVale(manager, data, usuario)` (el handler actual lo llama igual, sin cambio de comportamiento). El worker, dentro de una transacción: `INSERT INTO pedido_remoto_aplicado(uuid PK, vale_id)` + `crearVale`. Si el uuid ya existe → responde APLICADO con el `vale_id` guardado (un reintento después de un corte o de un TOMADO vencido nunca crea un segundo vale). TOMADO sin respuesta por más de 5 min vuelve a PENDIENTE y cae en ese mismo camino.
- **Permisos y límites con datos vivos del local**, no de la copia: al aplicar, el local verifica que el usuario esté activo y tenga `PEDIDO_REMOTO_VALE` y `RRHH_VALE_CREAR`, que el funcionario esté activo y que el monto no pase el tope configurable (por defecto ₲ 1.000.000; arriba de eso se rechaza con motivo). El vale queda **SOLICITADO**, con la marca «pedido remoto por X», y se confirma o se anula en el local con el flujo normal.
- La nube muestra el estado de cada pedido. RRHH del local muestra «vales remotos pendientes de confirmar» (control de conciliación de caja).

## 4. Pruebas
- Unitarias: lista blanca (recorrido de todos los métodos), escáner de columnas sensibles vs exclusiones, idempotencia (doble entrega, corte entre crear y responder, TOMADO vencido → 1 vale), permisos vivos (usuario dado de baja, sin permiso, funcionario inactivo, monto sobre tope → RECHAZADO), `crearVale` refactorizado con las pruebas actuales de vales sin cambios.
- Integración en la estación: Postgres «local» con copia de Don Franco + Postgres «nube» con las tres bases; ciclo A/B cronometrado con consultas corriendo durante el cambio; copia con migración más nueva → no se activa; vale pedido con el local apagado → se prende → SOLICITADO una sola vez → aparece en la copia siguiente.
- Seguridad: con Cloudflare Access apagado el sitio no se publica; desde una estación de bot no se llega a los contenedores; las tablas excluidas están vacías en la copia.
- UI: capturas de la app nube (barra «datos al HH:MM», ventas, pedido de vale y su estado) y de RRHH local con el vale remoto, mandadas a Gabriel.
- build, check, test:all sin fallas nuevas; CI verde. No toca cobro, factura ni PdV; igual se hace smoke de cobro + factura en la copia de Don Franco porque cambia main.ts.
- Piloto de 1 semana: el monitoreo de las 8 compara conteos de ventas y vales local vs nube.

## 5. Riesgos
| Riesgo | Cobertura |
|---|---|
| Cae la VM de Loom → cae la nube (y Loom) | Aceptado por Gabriel; el local vende igual |
| La nube satura la VM y tumba Loom | Límites duros en compose (postgres 1 CPU/1 GB, gourmet 1 CPU/1,5 GB, job de copia nice/ionice); alerta si la VM pasa 80% de memoria; se mide en el paso previo |
| Datos sensibles en la VM | Exclusiones con prueba, salud excluida, Cloudflare Access + login, red Docker aislada de los bots, volumen cifrado, auditoría |
| Escritura en la copia | Lista blanca + prueba + rol de solo lectura |
| Vale duplicado | Tabla `pedido_remoto_aplicado` con uuid PK en la misma transacción |
| Vale remoto indebido | Permisos y tope verificados en vivo en el local; queda SOLICITADO, sin mover plata |
| Copia vieja o de otra versión | Hora visible, verificación por migración, alerta |
| Dump pesado en pleno servicio | Se mide; si molesta, cada 20 min de 11 a 15 y de 19 a 1 |

## 6. Vuelta atrás
- Apagar el interruptor del worker en el local: no trae más pedidos. Los PENDIENTES se marcan CANCELADO y se le pasa la lista a Gabriel. Los vales ya creados son vales SOLICITADOS normales: se anulan o confirman con el flujo de siempre.
- `docker compose down` en la VM: el local no cambia. Borrar el usuario `nube_copia` (con passkey) y la entrada de la malla.
- Migración local nueva (`pedido_remoto_aplicado` y permisos): su `down` **no borra** la tabla (conserva la trazabilidad); se elimina a mano solo después de conciliar. Revert del código por PR.

## 7. Dependencias
- Sesión de la VM de Loom: paso 3.0, Docker compose, cloudflared + Cloudflare Access, DNS, aislamiento de red y volumen cifrado (yo entrego imagen, compose, scripts y runbook).
- OK de Gabriel: usuario `nube_copia` y la lista de emails con acceso.
- Esfuerzo: 2 a 3 semanas después del paso previo.

## 8. Observaciones de la auditoría (aprobada 24/12) que se aplican al implementar
1. Worker local → nube: **service token de Cloudflare Access** propio del worker, más el token de dispositivo de Gourmet. Sin bypass de rutas.
2. Versiones: la nube solo se actualiza junto con el local (si la copia es más vieja que la imagen, se mantiene la imagen anterior en paralelo hasta que el local migre). `pedido_remoto.version_esquema`: el worker rechaza con motivo un payload de versión que no entiende. Con prueba.
3. Datos personales: inventario de columnas personales (CI, teléfonos, datos bancarios, sueldos, direcciones) y decisión de Gabriel sobre cuáles se copian, antes de la etapa 2. Por defecto, los datos bancarios del funcionario no se copian.
4. Vales SOLICITADOS: verificar (con prueba) que no entren en liquidación, descuentos ni conciliaciones hasta confirmarse. Topes acumulados: máximo por funcionario por día y por usuario por día, configurables.
5. Vuelta atrás: el interruptor también **cierra el formulario en la nube**; los TOMADO terminan su transacción o vuelven a PENDIENTE y se cancelan. Prueba de vuelta atrás incluida.
6. Copia: grants de `nube_copia` sobre secuencias y default privileges; `pg_restore --no-owner` y re-grants de `nube_lectura`; DROP de la copia inactiva solo tras cerrar el pool viejo (terminate de sesiones de esa base); `pg_dump` con snapshot corto y medido en servicio; desbloqueo del volumen cifrado al reiniciar la VM documentado en el runbook.
7. Respaldo completo de la base local antes de instalar la versión con la migración nueva.

## 9. Decisión de Gabriel sobre datos personales (24/12 18:35)
Se copian **todos** los datos personales de funcionarios y clientes, también los bancarios (cédula, teléfono, dirección, sueldo, cuentas). Siguen fuera de la copia, como dice el plan, las claves, tokens y credenciales, y los datos de salud. Se actualiza el punto 3 de la sección 8.

## 10. Paso 3.0 — medición con la copia de la estación (24/12)
La PC del local está apagada. Se midió con la copia de Don Franco de la estación (respaldo automático del 24/10): base de 55 MB, `pg_dump -Fc` en 2,3 s (6,2 MB) y `pg_restore` en 7 s. Aunque hoy la base sea el doble, la copia cada 10 min entra con mucho margen (criterio: menos de 2 min). Lo que falta del paso 3.0 es solo la ruta VM → local, y no frena la programación: se resuelve antes de instalar en la VM.
Decisión de Gabriel (24/12 18:36, ante la pregunta del paso 3.0): «¿Realmente necesitas esos datos? ¿No hay algún backup guardado que podamos usar?» → se programa con la copia de respaldo y la ruta real queda como **puerta de instalación**, no de código.

## 11. Puerta de instalación en la VM (nada de esto se activa con el merge)
El merge solo agrega código inerte en el local: el worker queda apagado (`NUBE_PEDIDOS_ACTIVO=false`) y el modo nube existe solo con `FRC_MODO=cloud-readonly` en el contenedor. **No se instala la nube ni se crea el rol `nube_copia` hasta cumplir, en este orden, y anotar el resultado acá:**
1. Paso 3.0 real (Mr iMac, con la PC del local prendida): ruta VM → Postgres del local por la malla y `pg_dump` medido en servicio (criterio: < 2 min).
2. Volumen cifrado, red Docker propia y prueba de aislamiento desde una estación de bot (tiene que fallar).
3. Cloudflare Access con política por email y service token del worker limitado a `/api/nube/pedidos/*`. Sin Access no se publica.
4. Imagen construida (`deploy/nube/Dockerfile`), primer ciclo de `copiar.sh` contra el local real y verificación de tablas excluidas vacías.
5. Flujo completo real: vale pedido en la nube con el local apagado → se prende → SOLICITADO una sola vez → aparece en la copia siguiente.
6. Alerta de memoria de la VM al 80 % y alerta de copia vieja (> 30 min) o `nube_estado.alerta`.

## 12. Datos bancarios en la VM (decisión de la sección 9) y controles que la compensan
Los datos bancarios viajan porque Gabriel lo decidió. Los compensan los controles de la sección 11 (Access + login de Gourmet, volumen cifrado, red aislada de las estaciones de los bots), el rol de solo lectura `nube_lectura` (probado sobre la copia: SELECT sí, INSERT/UPDATE «permission denied») y la auditoría `nube_auditoria` (logins, pedidos, resultados y apertura de la bandeja, sin guardar claves).

## 13. Exclusiones: 20 columnas vs «23 candidatas»
El conteo del borrador (23) eran entidades encontradas a mano. El escáner de `test:nube-copia-exclusiones` cuenta columnas con nombre de secreto: hoy 20, y todas tienen decisión (10 tablas enteras fuera, 3 columnas vaciadas y 10 «no sensibles» con motivo). Las tablas enteras fuera tienen varias de esas columnas cada una, por eso los números no coinciden. La salud del funcionario llega con el PR #407 (todavía sin mergear): cuando entre, su tabla se suma a `EXCLUIR_TABLAS` y el test falla hasta que se decida.

## 14. Auditoría del PR #409 (24/12, sesión de la VM de Loom) — qué se cambió
| # | Hallazgo | Cambio |
|---|---|---|
| 1 | `/var/lib/frc-nube` 700 root: postgres (999) y gourmet (1001) no escriben | Dueños por subcarpeta `pg` 999, `gourmet` 1001, `tmp` 999 (700); raíz 711. Se recomienda LUKS sobre archivo loop; gocryptfs solo con `allow_other` + `user_allow_other`. SELinux Enforcing: `container_file_t` (RUNBOOK 2). |
| 2 | `copiar.sh` en el host contra 127.0.0.1:5433 no publicado | La copia corre en el contenedor `copia` (perfil `tareas`) dentro de la red `frc-nube`. **Ningún puerto publicado.** |
| 3 | Root para `/etc/frc-nube`, montaje y systemd; `loom` sin sudo | RUNBOOK en tramo A (root: Gabriel o quien habilite) y tramo B (sin root). Secretos en `/etc/frc-nube/secretos` root:1500 0440 como *docker secrets* (no en el entorno). Grupo 1500 sin personas. |
| 4 | Nadie crea roles, bases ni tablas | `deploy/nube/init/` (01-roles-y-bases.sql, 02-bandeja.sql, init.sh) idempotente; `test:nube-init` lo corre dos veces y prueba el primer ciclo con `nube_estado` vacío. |
| 5 | Grupo docker = root | No se decide: sección 15 para que Gabriel lo acepte por escrito. |
| 6 | Imagen y compose blandos | `read_only` + `tmpfs`, `cap_drop: ALL`, `no-new-privileges`, healthchecks (postgres, gourmet en la imagen), `depends_on` con `service_healthy`, límites de CPU/memoria, logs a journald. `postgres:16.6-bookworm`, `cloudflare/cloudflared:2024.12.2`, `debian:12.8-slim`, `node:20.18.1` solo en el build; digest al instalar. Node 18 / `--no-sandbox`: ver 15. |
| 7 | La imagen no existe | Job `nube-imagen` (`release-job-nube-imagen.yml`) que Gabriel suma a `release.yml` (el bot no puede tocar workflows): paquete privado en ghcr con digest. La VM la baja con un PAT clásico solo `read:packages`, como root. No se construye en la VM. |
| 8 | El origen confía solo en el túnel | `nube-acceso.ts`: cada pedido necesita `Cf-Access-Jwt-Assertion` RS256 válido (aud, iss, exp, nbf, kid, sin `alg none` ni HS256) contra las llaves de `<equipo>.cloudflareaccess.com/cdn-cgi/access/certs`. Personas → login + `NUBE_ACCESO`; service token → solo `/api/nube/pedidos/*`. `test:nube-puerta`. |
| 9 | copiar.sh frágil | `flock`; alerta en todo fallo (trap), sin ventas, tabla excluida con filas, migración nueva, disco > 90 % (`vigilar-disco.sh`, corta la copia), memoria > 80 %; latido del worker (`latido_local`) para no alertar con la PC apagada. |
| 10 | Login en solo lectura | Sesiones y refresh en `nube_bandeja.nube_sesion` (`sesiones-nube.ts`), no en la copia. `test:nube-login-copia` con usuarios reales de la copia de Don Franco: login, renovación (rotación, reuso → 401, dos a la vez → una gana), logout, inactivo, 0 INSERT/DELETE en la copia, rol `nube_lectura` → 42501. |
| 11 | Copia más vieja que la imagen | 42703/42P01/42883/42704 → 409 «la copia de datos es de una versión anterior; vuelve a estar al día cuando el local se prende», 42501 → 403 solo lectura; el resto sigue 500. Con prueba. |
| 12 | Vuelta atrás | Borrado seguro (`luksErase` / `shred`), revocación de PAT, service token, túnel, rol y ACL. Loom solo respalda `loom_*`; los PENDIENTES no tienen respaldo y **no se agrega** (decisión: duran hasta que el local se prende, no mueven plata y un respaldo sería otra copia de datos personales); al cerrar se le pasa la lista a Gabriel. |
| 13 | Paso 3.0 | `tailscale status/ping`, `pg_isready` desde contenedor, ACL Headscale solo `100.64.0.3 → local:5432`, `pg_hba` /32, Postgres local ≤ 16 (RUNBOOK 1). |

## 15. Riesgo residual — para que Gabriel lo acepte por escrito antes de instalar
1. **El grupo docker equivale a root.** Todas las sesiones de la VM y el lanzador de Loom están en `docker`. Quien tenga una sesión puede montar `/var/lib/frc-nube`, leer los secretos (`docker run -v /etc/frc-nube:/x`) o entrar a Postgres. Con la VM encendida y el volumen abierto, **el cifrado no protege nada**: solo protege el disco apagado, un snapshot o un respaldo de la VM. La separación real es **de red** (red Docker propia, sin puertos, ACL de malla) y de **personas** (quién tiene sesión en la VM).
   Mitigaciones que sí hay: contenedores sin root, `read_only`, `cap_drop ALL`, `no-new-privileges`; secretos como archivos 0440 fuera del entorno; rol `nube_lectura` sin escritura; Access + login + `NUBE_ACCESO`; auditoría de logins y pedidos; ningún dato de salud, clave ni token copiado.
   Mitigación que no está y Gabriel puede pedir: sacar `loom` y las sesiones de bots del grupo `docker` (usar Docker rootless o `sudo` con lista cerrada), o llevar la nube a una VM propia.
2. **Datos bancarios y sueldos** viajan porque Gabriel lo decidió (sección 9); con el punto 1, cualquiera con sesión en la VM puede leerlos.
3. **`TUNNEL_TOKEN`** queda en el entorno de cloudflared (visible con `docker inspect`). Con `cloudflared ≥ 2025.4` se pasa a `--token-file`; quien lo tiene puede levantar otro conector del túnel, pero detrás sigue Access.
4. **Electron 24 / Chromium 112 / Node 18.14 sin soporte**, y la app corre con `--no-sandbox`. En la nube no se abre ninguna página remota en un renderer (Electron solo levanta el servidor HTTP), por eso el riesgo es el de Node 18 en el servidor. Subir Electron es un cambio de toda la app, local incluido, y va en un plan aparte.
5. **Lecturas sin permiso propio**: de unos 323 métodos de lectura, unos 270 no piden permiso (en el local alcanza con estar logueado). En la nube los cubre la puerta (`NUBE_ACCESO` + Access): quien entre ve casi todo, incluidos `export-*` de reportes de RRHH.
6. Copia de hasta 10 min de atraso (o la última con el local apagado): se ve en la barra.

**Texto para aceptar:** «Acepto el riesgo residual de la sección 15 del PLAN-nube-fase0 (fecha). Quienes tienen sesión en la VM de Loom: …».

## 16. Pasada adversarial sobre los 46 archivos (24/12)
**Arreglado en esta vuelta:** comandas, pagos y avisos de WhatsApp que arrancaban también en la nube (ahora no corren schedulers ni seeds en `cloud-readonly`); el login escribía en la copia (sesiones a la bandeja); carrera al escribir `nube_estado` (upsert); doble entrega en `tomarPendientes` (`FOR UPDATE SKIP LOCKED`, probado con dos workers a la vez); un resultado repetido pisaba un APLICADO (transiciones cerradas); CORS reflejaba cualquier origen con credenciales (en la nube solo `NUBE_ORIGEN`, sin credenciales); rutas públicas, de dispositivos, de reset de clave y de red abiertas en la nube (cerradas); `export-*` de reportes de RRHH sin permiso (solo con `NUBE_ACCESO`, ver 15.5); zona horaria fija `America/Asuncion` en contenedores y Postgres; bloqueo de login por usuario (5 fallos → 429).
**Abierto (anotado, no frena la fase 0):**
- ~~Límite de tasa del login por IP compartida~~ → cerrado el 25/12 (18.3).
- `mustChangePassword`: en la nube no se puede cambiar la clave; los 7 de cocina que nunca entraron no pueden usar la nube hasta cambiarla en el local.
- El cambio de copia A/B corta las consultas en vuelo (503 de unos segundos).
- ~~El worker del local no trata un 409 como resuelto~~ → cerrado el 25/12 (18.4).
- Los permisos `nube-*` se leen de la copia (hasta 10 min de atraso): **se acepta** para la fase 0 (18.5).
- `/api/files/:id`: no hay archivos en `/data`, devuelve 404.
- El secreto JWT de la nube se genera en `/data` (volumen cifrado), no en los secretos.
- ~~`TRUST_PROXY=true`~~ → en la nube ya no se usa (18.3).
- ~~Topes de vales solo probados en SQLite~~ → probados en Postgres en la CI (18.2).
- Alguien con Access pero sin cuenta de Gourmet ve solo la pantalla de login (los RPC dan 401/403).
- Dos pedidos de vale a la vez para el mismo funcionario: en la nube, `SKIP LOCKED` evita que dos workers tomen el mismo; en el local se aplican de a uno (cola en el proceso), así los topes diarios se leen sin carrera, y el uuid (PK de `pedido_remoto_aplicado`) evita duplicados. Desde el 25/12, en Postgres los topes se vuelven a leer dentro de la transacción con `pg_advisory_xact_lock` por funcionario y por usuario: aunque hubiera dos procesos locales, no se pasan (18.2).

## 17. Decisiones de Gabriel
**Decidido el 25/12/2026** (chat con la sesión de la VM):
1. **Riesgo residual (15): aceptado para la fase 0.** Antes de la fase 1 se decide si la nube pasa a una VM propia (sería un gasto nuevo: se le consulta).
2. **Imagen:** paquete **privado** en ghcr; en la VM, PAT **clásico** de solo `read:packages`, con vencimiento, guardado solo para root (`/root/.docker/config.json`, 0600).
3. **Tramo A (root): lo hace Gabriel** con la llave de root. *Pendiente de aclarar:* si es para una prueba o para la instalación final (no está resuelto).

**Decidido el 25/12/2026** (pedido de Gabriel, alcance):
4. **La fase 0 es solo la nube de gestión.** La PWA de funcionarios queda para la **fase 1**. Ahí hay que diseñar: que cualquier funcionario con PWA pueda **pedir un vale** y **consultar su crédito** (cómo se identifica —usuario propio o vínculo a su ficha—, si entra por Access o por otra puerta, qué ve de lo suyo y nada de los demás, topes propios por funcionario y quién aprueba), sin abrirle la copia de gestión.
5. **Access (piloto): solo el correo de Gabriel.** Se suman otros emails recién después del piloto.
6. **`NUBE_ACCESO` y `PEDIDO_REMOTO_VALE`:** propietario, gerente de Don Franco, administración y RRHH. Nadie más.
7. **Tope por vale: ₲ 1.000.000** (`TOPES_POR_DEFECTO.montoMaximo`, ya en el código).

**Sin decidir todavía:**
8. Sumar el job `nube-imagen` a `release.yml` (el token del bot no puede tocar workflows).

## 18. Auditoría del 25/12 — huecos cerrados
1. **Prueba con contenedores en la CI.** Workflow nuevo `nube-contenedores` (en cada PR que toque `deploy/nube/**` o el código de la nube) que llama a `deploy/nube/ci/probar.sh`: construye la imagen; levanta con `deploy/nube/ci/docker-compose.ci.yml` (proyecto propio, red propia, sin cloudflared) el Postgres de la nube y uno «local» de ejemplo (`local-ejemplo.sql`: tablas normales con filas, 3 tablas de `exclusiones.txt` con datos y columnas sensibles con valores); corre `init.sh` **dos veces** y verifica roles, bases y bandeja; ciclo 1 de `copiar.sh` (`copia_a`, excluidas vacías, columnas sensibles en NULL, `nube_lectura` no escribe); levanta la app y prueba healthcheck y puerta de Access con `cf-falso` (JWKS por HTTPS con CA de prueba) y JWT de prueba (`jwt-prueba.js`): sin JWT, otra llave, vencido, aud o iss distinto, kid desconocido → 403, `X-Forwarded-For: 127.0.0.1` no abre el health, persona → 200, service token en `/api/rpc` → 403 y en `/api/nube/pedidos/pendientes` → 401 (pasa la puerta, falta el token de dispositivo); ciclo 2 (`copia_b`, la app sigue el puntero); ciclo 3 con una migración más nueva en el local: **no se activa** y queda la alerta. Sin secretos reales: todo se genera en el job. El «ensayo» en la VM sin root está en el RUNBOOK, sección 11, separado de la instalación.
2. **Topes de vales en Postgres** (`npm run test:nube-topes-pg`, paso nuevo del job `migrate-postgres` de la CI): tope por funcionario y por usuario, borde de medianoche en hora de Asunción con el servidor en UTC, pedidos a la vez en el mismo proceso y **desde dos conexiones distintas**. Esta última mostró que entre dos procesos se podían aplicar 2 vales de 300.000 contra un tope de 500.000: ahora, en Postgres, se toman `pg_advisory_xact_lock(7301, funcionario)` y `(7302, usuario)` dentro de la transacción del vale y se vuelven a leer los topes (17 OK). El tope por usuario cuenta todos los pedidos del día, también los rechazados (es un tope de intentos, a propósito).
3. **IP real del cliente.** En la nube `trustProxy` queda **apagado siempre** (se ignora `TRUST_PROXY`; `entrypoint.sh` ya no lo pone): `X-Forwarded-For` no se usa nunca. La IP real sale de `Cf-Connecting-IP` **solo si el pedido ya pasó la puerta de Access** (`ipClienteNube`); si no es una IP válida, la del socket. La puerta ahora va **antes** del límite de pedidos, así el límite del login cuenta por la IP real (`claveRateLimit` usa `ipNube`), igual que la auditoría y las sesiones. `esHealthcheckInterno` mira solo la IP del socket y rechaza si viene con `X-Forwarded-For`, `Cf-Connecting-IP` o JWT. Prueba (`test:nube-puerta`, sección G, con `trustProxy: true` a propósito): un XFF inventado no cambia la IP ni esquiva el 429; otra IP real tiene su propio cupo; XFF `127.0.0.1` no abre el healthcheck.
4. **Reintentos.** En la bandeja, un pedido TOMADO sin resultado vuelve a entregarse con backoff (5, 10, 20, 40, 60 min) y, pasados **5 intentos**, queda `SIN_CONFIRMAR` con su motivo y el evento `PEDIDO_SIN_CONFIRMAR` en `nube_auditoria`. El usuario ve «Sin confirmar: el local no respondió. Revisalo con RRHH antes de pedirlo de nuevo» (el vale puede haberse creado). Si el local avisa tarde, `SIN_CONFIRMAR → APLICADO/RECHAZADO` se registra. El worker del local trata el **409** como terminado (no reintenta: la nube ya lo dejó como `RESULTADO_EN_CONFLICTO` en `nube_auditoria`) y, si la pasada entera falla (nube caída), espera 30 s, 1, 2, 4… hasta 10 min. Claves de los roles: **hexadecimal** (`openssl rand -hex 24`); `init.sh` y `entrypoint.sh` no arrancan, con mensaje claro, si traen otro carácter o menos de 32. Pruebas: `test:nube-bandeja` (H) y `test:nube-pedidos-vale`.
5. **Permisos con hasta 10 min de atraso (usuario dado de baja): se acepta para la fase 0.** Por qué: lo único que escribe es el pedido de vale, y el local, al aplicarlo, vuelve a verificar **en vivo** que el usuario esté activo y tenga `PEDIDO_REMOTO_VALE` y `RRHH_VALE_CREAR` (y que el funcionario esté activo): un dado de baja no saca ningún vale. Lo que sí puede, en esa ventana, es **seguir viendo** la copia de solo lectura. Para cortarlo al instante: sacarle el email en Cloudflare Access (la puerta verifica el JWT en cada pedido). Cerrarlo del todo (que el local publique en la bandeja, en cada pasada, los usuarios activos con `NUBE_ACCESO` y la nube lo mire en cada RPC) se propone para la fase 1.

## 19. Prueba de contenedores: TLS de cf-falso (25/12)
Diagnóstico (reproducido en la VM de Loom con Electron 24.8.8): Electron 24 usa BoringSSL e **ignora `NODE_EXTRA_CA_CERTS` y `SSL_CERT_FILE`**, así que no confiaba en el certificado de `cf-falso` y `llavesAccessRemotas()` no bajaba el JWKS: la puerta rechazaba todo (5 chequeos en rojo por la misma causa). La CA y el certificado de prueba estaban bien (un Node normal los acepta).
Arreglo, **solo en la prueba**: el servicio `gourmet` de `deploy/nube/ci/docker-compose.ci.yml` lleva `NODE_TLS_REJECT_UNAUTHORIZED=0` (se sacaron `NODE_EXTRA_CA_CERTS`, `NUBE_CF_ACCESS_CERTS_URL` y el HTTP :8080 de `cf-falso.js`); el diagnóstico de `probar.sh` usa `fetch()` con `ELECTRON_RUN_AS_NODE=1`, lo mismo que la puerta, y `probar.sh` falla si la variable aparece fuera de `deploy/nube/ci`.
En producción no cambia nada: Cloudflare sirve el JWKS con certificado de CA pública, que Electron valida sin configuración. `NODE_TLS_REJECT_UNAUTHORIZED` no se usa nunca fuera de la prueba.

