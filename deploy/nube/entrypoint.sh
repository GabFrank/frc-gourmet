#!/bin/sh
# Arma app-settings.json y arranca Gourmet en modo nube. Las claves se leen de /run/secrets
# (archivos montados por el compose) y quedan solo en el entorno de este proceso: no aparecen
# en `docker inspect` ni en el archivo de configuración.
# Secretos: lectura_clave (rol nube_lectura), app_clave (rol nube_app), token_dispositivo.
# Variables: FRC_PG_HOST, FRC_PG_PORT, NUBE_CF_ACCESS_EQUIPO, NUBE_CF_ACCESS_AUD, NUBE_ORIGEN, FRC_PUERTO.
set -eu
S=${SECRETOS:-/run/secrets}
leer() { [ -s "$S/$1" ] || { echo "falta el secreto $1" >&2; exit 2; }; tr -d '\n' < "$S/$1"; }
[ "${FRC_MODO:-}" = "cloud-readonly" ] || { echo "FRC_MODO tiene que ser cloud-readonly" >&2; exit 1; }
: "${FRC_PG_HOST:?}" "${NUBE_CF_ACCESS_EQUIPO:?}" "${NUBE_CF_ACCESS_AUD:?}"

FRC_PG_USER=nube_lectura
FRC_PG_PASSWORD=$(leer lectura_clave)
NUBE_BANDEJA_URL="postgres://nube_app:$(leer app_clave | sed 's/%/%25/g;s/@/%40/g;s/:/%3A/g;s#/#%2F#g')@${FRC_PG_HOST}:${FRC_PG_PORT:-5432}/nube_bandeja"
NUBE_TOKEN_DISPOSITIVO=$(leer token_dispositivo)
export FRC_PG_USER FRC_PG_PASSWORD NUBE_BANDEJA_URL NUBE_TOKEN_DISPOSITIVO
# Detrás de cloudflared: la IP real del cliente para el límite del login (la red frc-nube no tiene otra entrada).
export TRUST_PROXY=${TRUST_PROXY:-true}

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
exec xvfb-run -a /app/node_modules/electron/dist/electron /app --no-sandbox --disable-gpu --disable-dev-shm-usage
