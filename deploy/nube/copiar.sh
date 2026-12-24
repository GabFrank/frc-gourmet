#!/usr/bin/env bash
# Nube fase 0 (docs/planes/PLAN-nube-fase0.md, 3.2): copia de la base del local a la
# copia INACTIVA (copia_a / copia_b), verificación y cambio del puntero copia_activa.
# Corre en la VM cada 10 min (cron o systemd timer). No toca nunca la base del local
# más que para leer con el usuario nube_copia.
#
# Variables (en /etc/frc-nube/copia.env, permisos 600):
#   LOCAL_DSN   postgres://nube_copia:...@<ip-malla-local>:5432/frc_gourmet
#   NUBE_PG     postgres://postgres:...@127.0.0.1:5433   (Postgres de la nube, sin base)
#   EXCLUIR     tablas separadas por espacio (de electron/services/nube/copia-exclusiones.ts)
#   LIMPIAR     "tabla.columna" separadas por espacio
#   MIGRACION_IMAGEN_TS  timestamp de la última migración que conoce la imagen gourmet-nube
set -euo pipefail
source /etc/frc-nube/copia.env

psql_nube() { psql "$NUBE_PG/$1" -v ON_ERROR_STOP=1 -Atq -c "$2"; }

activa=$(psql_nube nube_bandeja "SELECT valor FROM nube_estado WHERE clave='copia_activa'" || true)
if [ "$activa" = "copia_a" ]; then destino=copia_b; else destino=copia_a; fi

dump=$(mktemp /var/lib/frc-nube/tmp/dump.XXXXXX)
trap 'rm -f "$dump"' EXIT

args=()
for t in $EXCLUIR; do args+=(--exclude-table-data="public.$t"); done
nice -n 10 ionice -c3 pg_dump "$LOCAL_DSN" -Fc --no-owner --no-privileges "${args[@]}" -f "$dump"

# La copia inactiva no tiene conexiones: el pool de la app ya se cerró al cambiar de copia.
psql_nube postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$destino'" >/dev/null
psql_nube postgres "DROP DATABASE IF EXISTS $destino"
psql_nube postgres "CREATE DATABASE $destino"
pg_restore -d "$NUBE_PG/$destino" --no-owner --no-privileges "$dump"

for tc in $LIMPIAR; do
  psql_nube "$destino" "UPDATE \"${tc%%.*}\" SET \"${tc##*.}\" = NULL"
done

# Verificación: la copia tiene ventas y su última migración la conoce la imagen.
ventas=$(psql_nube "$destino" "SELECT count(*) FROM ventas")
ultima=$(psql_nube "$destino" "SELECT max(timestamp) FROM typeorm_migrations")
if [ "${ventas:-0}" -le 0 ]; then echo "copia sin ventas: no se activa" >&2; exit 1; fi
if [ "${ultima:-0}" -gt "$MIGRACION_IMAGEN_TS" ]; then
  psql_nube nube_bandeja "INSERT INTO nube_estado (clave, valor) VALUES ('alerta','copia más nueva que la nube: $ultima') ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor"
  echo "la copia trae una migración más nueva que la imagen ($ultima): no se activa" >&2
  exit 1
fi

psql_nube "$destino" "GRANT CONNECT ON DATABASE $destino TO nube_lectura; GRANT USAGE ON SCHEMA public TO nube_lectura; GRANT SELECT ON ALL TABLES IN SCHEMA public TO nube_lectura"
psql_nube nube_bandeja "INSERT INTO nube_estado (clave, valor) VALUES ('copia_activa','$destino') ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor"
psql_nube nube_bandeja "INSERT INTO nube_estado (clave, valor) VALUES ('copia_hora', to_char(now() AT TIME ZONE 'America/Asuncion','YYYY-MM-DD HH24:MI')) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor"
psql_nube nube_bandeja "DELETE FROM nube_estado WHERE clave='alerta'"
echo "copia activa: $destino ($ventas ventas, migración $ultima)"
