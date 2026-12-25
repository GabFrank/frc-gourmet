#!/bin/sh
# Arma app-settings.json y arranca Gourmet en modo nube. Las claves se leen de /run/secrets
# (archivos montados por el compose) y quedan solo en el entorno de este proceso: no aparecen
# en `docker inspect` ni en el archivo de configuración.
# Secretos: lectura_clave (rol nube_lectura), app_clave (rol nube_app), token_dispositivo.
# Variables: FRC_PG_HOST, FRC_PG_PORT, NUBE_CF_ACCESS_EQUIPO, NUBE_CF_ACCESS_AUD, NUBE_ORIGEN, FRC_PUERTO.
set -eu
S=${SECRETOS:-/run/secrets}
leer() { [ -s "$S/$1" ] || { echo "falta el secreto $1" >&2; exit 2; }; tr -d '\n' < "$S/$1"; }
# Las claves de los roles van en hexadecimal (openssl rand -hex 24, RUNBOOK): sin @ : / % ? # ni
# espacios que rompan la URL de la bandeja o el archivo de configuración. Si no, no arranca.
hex() { v=$(leer "$1"); case "$v" in *[!0-9a-fA-F]*) echo "el secreto $1 tiene caracteres no permitidos: generalo con «openssl rand -hex 24»" >&2; exit 3;; esac; [ ${#v} -ge 32 ] || { echo "el secreto $1 es muy corto (mínimo 32 caracteres hex)" >&2; exit 3; }; printf %s "$v"; }
[ "${FRC_MODO:-}" = "cloud-readonly" ] || { echo "FRC_MODO tiene que ser cloud-readonly" >&2; exit 1; }
: "${FRC_PG_HOST:?}" "${NUBE_CF_ACCESS_EQUIPO:?}" "${NUBE_CF_ACCESS_AUD:?}"

FRC_PG_USER=nube_lectura
hex lectura_clave >/dev/null; hex app_clave >/dev/null
FRC_PG_PASSWORD=$(hex lectura_clave)
NUBE_BANDEJA_URL="postgres://nube_app:$(hex app_clave)@${FRC_PG_HOST}:${FRC_PG_PORT:-5432}/nube_bandeja"
NUBE_TOKEN_DISPOSITIVO=$(leer token_dispositivo)
export FRC_PG_USER FRC_PG_PASSWORD NUBE_BANDEJA_URL NUBE_TOKEN_DISPOSITIVO
# Sin TRUST_PROXY: en la nube X-Forwarded-For no se usa; la IP real sale de Cf-Connecting-IP
# solo después de la puerta de Access (electron/server/nube-acceso.ts, ipClienteNube).
unset TRUST_PROXY

umask 077
cat > /data/app-settings.json <<JSON
{
  "mode": "server",
  "timezone": "America/Asuncion",
  "database": { "type": "postgres", "host": "${FRC_PG_HOST}", "port": ${FRC_PG_PORT:-5432}, "database": "copia_a", "username": "nube_lectura" },
  "network": { "serverPort": ${FRC_PUERTO:-7070} }
}
JSON
# La base real la elige el puntero copia_activa apenas arranca (seguirCopiaActiva).
export FRC_USER_DATA=/data
# --no-sandbox: en modo nube no se abre ninguna ventana (main.ts), así que no hay renderer con
# contenido que aislar; el aislamiento lo dan el contenedor (read_only, cap_drop ALL,
# no-new-privileges, uid 1001) y la red frc-nube.
echo "[entrypoint] arrancando Gourmet nube en el puerto ${FRC_PUERTO:-7070}" >&2
# xvfb-run NO puede ser el PID 1 del contenedor: el kernel ignora ahí la SIGUSR1 con la que Xvfb
# avisa que está listo, xvfb-run espera para siempre y Electron nunca arranca (puerto 7070 cerrado,
# «unhealthy»; prueba de CI y VM de Loom, 25/12). Por eso el servicio gourmet va con `init: true`
# en los dos compose (tini es el PID 1 y xvfb-run queda como hijo). Sin init, no arranca.
exec xvfb-run -a /app/node_modules/electron/dist/electron /app --no-sandbox --disable-gpu --disable-dev-shm-usage
