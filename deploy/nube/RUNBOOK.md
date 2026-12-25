# Runbook — Gourmet Nube (fase 0) en la VM de Loom

Plan: `docs/planes/PLAN-nube-fase0.md` (secciones 11, 14, 15 y 16). El CEO FRC Gourmet entrega imagen, compose, scripts y este runbook. **Nada se instala hasta cumplir la puerta de instalación (sección 0) y hasta que Gabriel acepte por escrito el riesgo residual (plan, sección 15).**

El runbook va en dos tramos:
- **Tramo A — requiere root** (`/etc/frc-nube`, volumen cifrado, systemd, login a ghcr, Docker). En la VM el usuario `loom` **no tiene sudo**: lo hace Gabriel (su llave de root) o quien él habilite por escrito.
- **Tramo B — sin root**: verificaciones y operación diaria que se pueden hacer desde una sesión sin privilegios (Mr iMac, el CEO, Cloudflare desde el panel web).

Ningún secreto va a una ruta legible por las sesiones de la VM. Los secretos viven en `/etc/frc-nube/secretos` (root:1500, 0440) y el grupo 1500 (`frc-nube`) **no tiene personas**: solo lo usan los contenedores con `group_add`.

---

## 0. Puerta de instalación
No se instala hasta cumplir y anotar en el plan (sección 11), en orden: paso 3.0 real, volumen cifrado + aislamiento, Access + service token, imagen publicada, primer ciclo de copia, flujo completo de un vale y alertas. Además: riesgo residual aceptado por Gabriel por escrito.

## 1. Paso 3.0 — ruta VM → Postgres del local (tramo B, con la PC del local prendida)
La VM ya tiene IP de malla (`100.64.0.3`, conector de la bodega), así que la ruta probablemente existe.
1. `tailscale status` en la VM: buscar el nodo del servidor de Don Franco y su IP `100.64.x.y`. Si no está, Gabriel lo suma a Headscale.
2. `tailscale ping <ip-local>` (latencia directa o por DERP) y, desde un contenedor sin puertos: `docker run --rm --network host postgres:16.6-bookworm pg_isready -h <ip-local> -p 5432` (lo corre root en el tramo A si la sesión no está en `docker`).
3. **ACL mínima en Headscale** (la aplica Gabriel): solo `100.64.0.3 → <ip-local>:5432/tcp`. Nada más hacia el local, y nada del local hacia la VM. Ejemplo:
   `{"action":"accept","src":["100.64.0.3"],"dst":["<ip-local>:5432"]}`
4. En el local: versión de Postgres ≤ 16 (el `pg_dump` del contenedor es 16.6; si el local fuera 17, se sube la imagen). `pg_hba.conf`: una sola línea `host <base> nube_copia 100.64.0.3/32 scram-sha-256`.
5. Medir `pg_dump` por la malla en horario de servicio (criterio < 2 min; con la copia de la estación: 2,3 s el dump, 9 s el ciclo).

## 2. Volumen cifrado y dueños (tramo A, root)
**Recomendado: LUKS sobre archivo loop** (Docker ve un sistema de archivos normal, sin FUSE):
```
fallocate -l 4G /var/lib/frc-nube.img
cryptsetup luksFormat --type luks2 /var/lib/frc-nube.img          # frase en la bóveda de Gabriel, no en la VM
cryptsetup open /var/lib/frc-nube.img frc-nube && mkfs.ext4 -L frc-nube /dev/mapper/frc-nube
mkdir -p /var/lib/frc-nube && mount /dev/mapper/frc-nube /var/lib/frc-nube
```
Dueños por subcarpeta (los contenedores corren sin root):
```
chown root:root /var/lib/frc-nube && chmod 711 /var/lib/frc-nube
install -d -o 999  -g 999  -m 700 /var/lib/frc-nube/pg        # postgres (uid 999)
install -d -o 1001 -g 1001 -m 700 /var/lib/frc-nube/gourmet   # gourmet (uid 1001): secreto JWT, logs
install -d -o 999  -g 999  -m 700 /var/lib/frc-nube/tmp       # contenedor copia (uid 999): dump temporal
```
**SELinux**: hoy está en Permissive. En Enforcing, los bind mounts necesitan la etiqueta `container_file_t`: montar con `-o context=system_u:object_r:container_file_t:s0`, o `semanage fcontext -a -t container_file_t '/var/lib/frc-nube(/.*)?' && restorecon -R /var/lib/frc-nube`. Lo mismo para `/etc/frc-nube/secretos` y `/opt/frc-nube`.

Alternativa gocryptfs: `gocryptfs -allow_other /var/lib/frc-nube.enc /var/lib/frc-nube` con `user_allow_other` en `/etc/fuse.conf` (sin eso Docker no ve la carpeta). Se lleva peor con los uid de los contenedores y con SELinux; por eso se prefiere LUKS.

**Al reiniciar la VM**: root abre el volumen (`cryptsetup open` + `mount`) y después `systemctl start frc-nube`. Los units tienen `ConditionPathIsMountPoint`: si no está montado, la nube no arranca (el local sigue igual).

## 3. Configuración y secretos (tramo A, root)
```
groupadd -g 1500 frc-nube            # sin miembros humanos
install -d -o root -g root -m 711 /etc/frc-nube
install -d -o root -g 1500 -m 750 /etc/frc-nube/secretos
```
Archivos en `/etc/frc-nube/secretos` (root:1500, **0440**, una línea cada uno): `pg_superclave`, `lectura_clave`, `app_clave` (estas tres **en hexadecimal**: `openssl rand -hex 24 > /etc/frc-nube/secretos/<nombre>`; `init.sh` y `entrypoint.sh` se niegan a arrancar con un mensaje claro si traen otro carácter —`@ : / % ? #` rompen la URL de la bandeja—), `token_dispositivo` (32+ caracteres, el mismo del llavero del local), `local_dsn` (`postgres://nube_copia:…@<ip-local>:5432/<base>`).
Archivos root:root **0600**: `/etc/frc-nube/compose.env` (`GOURMET_VERSION`, `NUBE_CF_ACCESS_EQUIPO`, `NUBE_CF_ACCESS_AUD`, `MIGRACION_IMAGEN_TS`) y `/etc/frc-nube/cloudflared.env` (`TUNNEL_TOKEN`).
Código en `/opt/frc-nube` (root, 0755): `docker-compose.yml`, `copiar.sh`, `exclusiones.txt`, `init/`, `vigilar-disco.sh`, sacados del tag de la release (no de develop).

## 4. Imagen (tramo A, root)
- La publica el job `nube-imagen` (`deploy/nube/release-job-nube-imagen.yml`, lo suma Gabriel a `release.yml`) como paquete **privado** `ghcr.io/gabfrank/frc-gourmet-nube:<versión>` y deja el digest en el resumen del run. **No se construye en la VM** (disco al 84 %).
- Credencial de la VM: un PAT **clásico** de Gabriel con **solo `read:packages`** (los fine-grained no sirven para ghcr), con vencimiento. `docker login ghcr.io` como root → queda en `/root/.docker/config.json` (0600). Ninguna sesión lo lee.
- En `docker-compose.yml` se fija por digest al instalar: `image: ghcr.io/gabfrank/frc-gourmet-nube:<versión>@sha256:<digest>`.

## 5. Base de la nube (tramo A, root; idempotente)
```
cd /opt/frc-nube && docker compose up -d --wait postgres
docker compose run --rm -T copia /nube/init/init.sh     # roles nube_lectura/nube_app, bases copia_a/copia_b/nube_bandeja, tablas
docker compose run --rm -T copia                        # primer ciclo: con nube_estado vacío activa copia_a
```
Se puede correr `init.sh` las veces que haga falta (lo prueba `npm run test:nube-init`, incluido el primer ciclo).

## 6. Cloudflare (tramo B, panel de Cloudflare de Gabriel)
- Túnel nuevo `frc-nube` → servicio `http://gourmet:7070`, hostname `nube.frc-gourmet.com`. Su token va a `cloudflared.env` (tramo A).
- **Access obligatorio**: aplicación con política por email (lista de Gabriel, código por correo, sesión de 8 h). Anotar el **AUD** y el **equipo** (`<equipo>.cloudflareaccess.com`) en `compose.env`: sin ellos el contenedor no arranca y la app rechaza todo pedido sin `Cf-Access-Jwt-Assertion` válido (403), aunque llegue por el túnel.
- **Certificados:** la puerta baja las llaves de Access (`https://<equipo>.cloudflareaccess.com/cdn-cgi/access/certs`) con `fetch()` de Electron. Cloudflare las sirve con certificado de **CA pública**, que Electron valida sin configurar nada: en producción no se agrega ninguna CA ni variable de TLS. `NODE_TLS_REJECT_UNAUTHORIZED` **no se usa nunca** fuera de la prueba de CI (`probar.sh` falla si aparece fuera de `deploy/nube/ci`).
- **Service token** del worker del local, con política propia solo para `/api/nube/pedidos/*`. Id y secreto al llavero del servidor del local (servicio `frc-gourmet-nube`: `cf-access-client-id`, `cf-access-client-secret`, `token-dispositivo`).

## 7. Arranque y copia cada 10 min (tramo A, root)
```
cp deploy/nube/systemd/frc-nube*.{service,timer} /etc/systemd/system/ && systemctl daemon-reload
systemctl enable --now frc-nube.service frc-nube-copia.timer
```
- La copia corre en el contenedor `copia` (red `frc-nube`, **ningún puerto publicado**), con `flock` (no corren dos), `nice` y `vigilar-disco.sh` antes (corta si `/` o el volumen pasan 90 %, alerta si la memoria pasa 80 %).
- Cualquier salida que no sea «copia activa» deja `nube_estado.alerta` (fallo, sin ventas, tabla excluida con filas, migración más nueva que la imagen, disco). La barra de la app la muestra.
- Copia vieja: solo alerta si el worker del local dio latido en los últimos 10 min y su base no responde. Con la PC apagada no hay alerta diaria.

## 8. Operación (tramo B)
- Estado: `journalctl -u frc-nube-copia -n 50` (lectura de journal: si la sesión no está en `systemd-journal`, lo hace root) y la barra «datos al HH:MM» de la app.
- **Actualizar versión** (tramo A): cuando sale una release, cambiar `GOURMET_VERSION` (+ digest) y `docker compose up -d gourmet` **antes** de que el local la instale; después `MIGRACION_IMAGEN_TS`. Si la copia trae una migración más nueva que la imagen, no se activa y queda alerta.

## 9. Prueba de aislamiento (tramo B, desde una estación de bot)
- `nc -zv 100.64.0.3 5432`, `nc -zv <ip-vm> 7070` y `nc -zv <ip-vm> 5433` tienen que **fallar**. `curl https://nube.frc-gourmet.com/api/health` sin Access tiene que dar la pantalla de Access, nunca la app.
- Desde el túnel con un email autorizado pero **sin** usuario Gourmet con `NUBE_ACCESO`: solo la pantalla de login; el login responde 403.

## 10. Vuelta atrás
1. Local: `NUBE_PEDIDOS_ACTIVO=false`. Nube: cerrar la bandeja (cancela los PENDIENTES). La lista de cancelados se exporta y se le pasa a Gabriel: **no hay respaldo de la bandeja** (Loom solo respalda sus volúmenes `loom_*`; `/var/lib/frc-nube` no entra). Decisión: no se agrega un respaldo cifrado — un PENDIENTE solo vive hasta que el local se prende, no mueve plata y quien lo pidió lo vuelve a pedir; un respaldo sería otra copia de datos personales fuera del volumen.
2. Tramo A: `systemctl disable --now frc-nube-copia.timer frc-nube.service`, `docker compose down -v`, `docker image rm` de las imágenes de la nube, `docker logout ghcr.io`.
3. **Borrado seguro de datos personales**: `umount /var/lib/frc-nube && cryptsetup luksErase -q /var/lib/frc-nube.img` (destruye las llaves: lo cifrado queda ilegible) y `cryptsetup close frc-nube; rm -f /var/lib/frc-nube.img`. Con gocryptfs: desmontar y `shred -u` del `gocryptfs.conf` y borrar `/var/lib/frc-nube.enc`. `shred -u` de `/etc/frc-nube/secretos/*` y de los `.env`.
4. Revocar: el PAT de ghcr, el service token y el túnel en Cloudflare, `DROP ROLE nube_copia` en el local (con passkey), la línea de `pg_hba.conf` y la ACL de Headscale.
5. El local no cambia: los vales ya creados son SOLICITADOS normales.

---

## 11. Ensayo sin root en la VM de Loom (NO es la instalación)
Sirve para ver los contenedores andando en la VM **antes** del tramo A, sin tocar nada de la instalación final. Es la misma prueba que corre la CI en cada PR (workflow `nube-contenedores`, script `deploy/nube/ci/probar.sh`). **No ejecutarlo sin el OK de Gabriel**; no lo dispara el merge.

Reglas del ensayo:
- **Sin sudo ni root:** lo corre una sesión que ya está en el grupo `docker` (Mr iMac o la sesión de la VM). No toca `/etc/frc-nube`, `/var/lib/frc-nube`, systemd ni el volumen cifrado.
- **Carpetas temporales:** todo va a `DIR_TMP` (por defecto `mktemp -d`); al terminar se borra.
- **Proyecto compose con otro nombre y red propia:** `COMPOSE_PROJECT_NAME=frc-nube-ensayo` (nunca `frc-nube`), con la red y los volúmenes de `deploy/nube/ci/docker-compose.ci.yml`; no publica puertos ni se une a la red `frc-nube`.
- **Sin Cloudflare:** no hay cloudflared ni túnel; `cf-falso` hace de Access con una llave RSA de prueba generada en el momento. Su certificado es de una CA de prueba y Electron 24 (BoringSSL) ignora `NODE_EXTRA_CA_CERTS` y `SSL_CERT_FILE`, así que solo el servicio `gourmet` del compose de prueba lleva `NODE_TLS_REJECT_UNAUTHORIZED=0`. Es exclusivo de la prueba: no se copia nunca a `docker-compose.yml` ni a `compose.env`.
- **Sin datos reales:** la base «local» es `deploy/nube/ci/local-ejemplo.sql` (datos inventados); no se conecta al Postgres de Don Franco. Los secretos son de prueba (`openssl rand -hex 24`) y mueren con `DIR_TMP`.

Pasos (desde una copia del repo en el tag o la rama a probar):
```
df -h /                       # si quedan menos de 8 GB libres, no construir: usar una imagen ya publicada
export COMPOSE_PROJECT_NAME=frc-nube-ensayo
# Con imagen publicada (recomendado, la VM está al 84 % de disco):
IMAGEN=ghcr.io/gabfrank/frc-gourmet-nube:<versión> CONSTRUIR=0 deploy/nube/ci/probar.sh
# o, si hay disco, construyéndola: deploy/nube/ci/probar.sh
```
Qué verifica: imagen, `init.sh` dos veces, copia A/B con tablas excluidas vacías y columnas sensibles en NULL, bloqueo de una copia con migración más nueva, healthcheck, y la puerta de Access (sin JWT, otra llave, vencido, aud o iss distinto, kid desconocido → 403; persona → 200; service token fuera de `/api/nube/pedidos` → 403). Sale con 0 si pasa todo; al final hace `docker compose down -v` y borra `DIR_TMP` (con `MANTENER=1` deja todo para mirar y avisa cómo bajarlo).
Después del ensayo: `docker ps -a --filter label=com.docker.compose.project=frc-nube-ensayo` tiene que salir vacío.
