#!/usr/bin/env bash
# Nube fase 0: deja el Postgres de la nube listo (roles, bases y tablas). Idempotente.
# Corre en el contenedor `copia` (misma red frc-nube, sin puertos publicados):
#   docker compose -f deploy/nube/docker-compose.yml run --rm copia /nube/init/init.sh
# Lee las claves de /run/secrets (ver RUNBOOK.md, sección 3). No imprime ninguna.
set -euo pipefail
S=${SECRETOS:-/run/secrets}
leer() { [ -s "$S/$1" ] || { echo "falta el secreto $1" >&2; exit 2; }; tr -d '\n' < "$S/$1"; }
# Claves de los roles en hexadecimal (openssl rand -hex 24): van en URLs y en psql -v.
for c in lectura_clave app_clave; do
  v=$(leer "$c")
  [[ "$v" =~ ^[0-9a-fA-F]{32,}$ ]] || { echo "el secreto $c tiene que ser hexadecimal de 32+ caracteres: generalo con «openssl rand -hex 24»" >&2; exit 3; }
done

export PGHOST=${NUBE_PG_HOST:-postgres} PGPORT=${NUBE_PG_PORT:-5432} PGUSER=${NUBE_PG_SUPERUSUARIO:-postgres}
PGPASSWORD=$(leer pg_superclave); export PGPASSWORD
DIR=$(cd "$(dirname "$0")" && pwd)

for i in $(seq 1 30); do pg_isready -q && break; sleep 2; done
pg_isready -q || { echo "el Postgres de la nube no responde" >&2; exit 1; }

psql -d postgres -X -q -v lectura_clave="$(leer lectura_clave)" -v app_clave="$(leer app_clave)" -f "$DIR/01-roles-y-bases.sql"
PGUSER=nube_app PGPASSWORD=$(leer app_clave) psql -d nube_bandeja -X -q -f "$DIR/02-bandeja.sql"

# Control: lo que tiene que quedar.
psql -d postgres -X -Atq -c "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE datname IN ('copia_a','copia_b','nube_bandeja')"
psql -d nube_bandeja -X -Atq -c "SELECT string_agg(tablename, ' ' ORDER BY tablename) FROM pg_tables WHERE schemaname='public'"
echo "init: listo"
