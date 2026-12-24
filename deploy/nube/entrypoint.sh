#!/bin/sh
# Arma app-settings.json desde el entorno (gourmet.env) y arranca Gourmet en modo nube.
# Variables: FRC_PG_HOST, FRC_PG_PORT, FRC_PG_USER (rol nube_lectura), FRC_PG_PASSWORD,
# NUBE_BANDEJA_URL (rol nube_app), NUBE_TOKEN_DISPOSITIVO, FRC_PUERTO (por defecto 7070).
set -eu
: "${FRC_PG_HOST:?}" "${FRC_PG_USER:?}" "${FRC_PG_PASSWORD:?}" "${NUBE_BANDEJA_URL:?}" "${NUBE_TOKEN_DISPOSITIVO:?}"
[ "${FRC_MODO:-}" = "cloud-readonly" ] || { echo "FRC_MODO tiene que ser cloud-readonly" >&2; exit 1; }
umask 077
cat > /data/app-settings.json <<JSON
{
  "mode": "server",
  "database": { "type": "postgres", "host": "${FRC_PG_HOST}", "port": ${FRC_PG_PORT:-5432}, "database": "copia_a", "username": "${FRC_PG_USER}" },
  "network": { "serverPort": ${FRC_PUERTO:-7070} }
}
JSON
# La base real la elige el puntero copia_activa a los pocos segundos de arrancar.
export FRC_USER_DATA=/data
exec xvfb-run -a npx electron . --no-sandbox --disable-gpu
