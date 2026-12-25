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
# Sin xvfb-run: como PID 1 del contenedor se queda esperando la señal de Xvfb y nunca lanza la app
# (visto en la prueba de CI del 25/12). Xvfb a mano, se espera su socket y se lanza Electron.
Xvfb :99 -screen 0 1280x1024x24 -nolisten tcp >/dev/null 2>&1 &
for _ in $(seq 1 40); do [ -S /tmp/.X11-unix/X99 ] && break; sleep 0.5; done
[ -S /tmp/.X11-unix/X99 ] || { echo "Xvfb no arrancó en 20 s" >&2; exit 4; }
export DISPLAY=:99
exec /app/node_modules/electron/dist/electron /app --no-sandbox --disable-gpu --disable-dev-shm-usage
