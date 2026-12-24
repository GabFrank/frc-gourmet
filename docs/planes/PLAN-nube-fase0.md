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
