# Runbook — Gourmet Nube (fase 0) en la VM de Loom

Plan: `docs/planes/PLAN-nube-fase0.md`. Lo instala quien administra la VM de Loom. El CEO FRC Gourmet entrega la imagen, este runbook y los scripts.

## 0. Puerta de instalación
No se instala hasta cumplir y anotar la sección 11 del plan (paso 3.0 real, aislamiento, Access, imagen, flujo completo y alertas).

## 1. Antes de instalar (paso 3.0 del plan)
1. Ver por qué ruta llega la VM al Postgres de Don Franco (Headscale/Tailscale o túnel TCP de Cloudflare). Si no hay ruta por la malla, se suma el servidor del local a Headscale con una ACL que solo deje VM → local:5432.
2. En el Postgres del local, con la passkey de Gabriel y un respaldo de roles antes: `CREATE ROLE nube_copia LOGIN PASSWORD '…' CONNECTION LIMIT 2;`, `GRANT CONNECT`, `GRANT USAGE ON SCHEMA public`, `GRANT SELECT ON ALL TABLES IN SCHEMA public`, `GRANT SELECT ON ALL SEQUENCES IN SCHEMA public`, `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO nube_copia`, y en `pg_hba.conf` solo la IP de malla de la VM.
3. Medir `pg_dump` por la ruta real en horario de servicio. Con la copia de la estación tarda 2 s el dump y 9 s el ciclo completo.

## 2. Carpeta cifrada
- `/var/lib/frc-nube` en gocryptfs (o LUKS), con permisos 700 y dueño root. Al reiniciar la VM hay que desbloquearla (`gocryptfs /var/lib/frc-nube.enc /var/lib/frc-nube`) antes de `docker compose up`. Mientras siga bloqueada, la nube está caída y el local sigue igual.

## 3. Archivos de configuración (en /etc/frc-nube, con permisos 600)
- `postgres.env`: `POSTGRES_PASSWORD`.
- `gourmet.env`: `FRC_PG_HOST=postgres`, `FRC_PG_USER=nube_lectura`, `FRC_PG_PASSWORD`, `NUBE_BANDEJA_URL=postgres://nube_app:…@postgres/nube_bandeja`, `NUBE_TOKEN_DISPOSITIVO` (32+ caracteres, el mismo que va en el llavero del local) y el secreto JWT. La imagen (`deploy/nube/Dockerfile`) la publica el workflow de release como `ghcr.io/gabfrank/frc-gourmet-nube:<versión>`.
- `cloudflared.env`: `TUNNEL_TOKEN`.
- `copia.env`: ver la cabecera de `copiar.sh`. `EXCLUIR` y `LIMPIAR` salen de `electron/services/nube/copia-exclusiones.ts`.

## 4. Cloudflare
- Un túnel nuevo hacia `gourmet:PUERTO` → `nube.frc-gourmet.com`.
- **Access obligatorio**: una aplicación con política por email (solo los que autorice Gabriel, con código por correo). Sin Access no se publica.
- **Service token** para el worker del local, con una política propia que solo permita `/api/nube/pedidos/*`. Su id y su secreto van al llavero del servidor del local (servicio `frc-gourmet-nube`: `cf-access-client-id`, `cf-access-client-secret`, `token-dispositivo`).

## 5. Copia cada 10 minutos
- Un systemd timer cada 10 min que corre `copiar.sh` (con `nice` e `ionice`).
- Alerta si `nube_estado.copia_hora` tiene más de 30 min con el local prendido, o si existe `nube_estado.alerta`.

## 6. Actualizar la versión
- Cuando sale una release, se cambia `GOURMET_VERSION` y se hace `docker compose up -d gourmet`, **antes** de que el local la instale. Después se pone en `copia.env` el `MIGRACION_IMAGEN_TS` nuevo. Si la copia trae una migración más nueva que la imagen, no se activa y queda la alerta.

## 7. Prueba de aislamiento
- Desde la estación de un bot, `nc -zv <ip-vm> 5433` y una conexión al puerto de gourmet tienen que **fallar**.

## 8. Vuelta atrás
- En el local se apaga `NUBE_PEDIDOS_ACTIVO` y en la nube se cierra la bandeja, que cancela los PENDIENTES. Se le pasa la lista a Gabriel.
- `docker compose down` y se borra el rol `nube_copia` del local con passkey. El local no cambia.
- **Imagen:** el job de `release-job-nube-imagen.yml` se suma a `release.yml` a mano (el token del bot no tiene permiso de workflows). Mientras tanto: `docker build -f deploy/nube/Dockerfile -t ghcr.io/gabfrank/frc-gourmet-nube:<versión> .` en la VM.
