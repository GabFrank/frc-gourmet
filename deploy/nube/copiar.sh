#!/usr/bin/env bash
# Nube fase 0 (docs/planes/PLAN-nube-fase0.md, 3.2): copia de la base del local a la copia
# INACTIVA (copia_a / copia_b), verificación y cambio del puntero copia_activa.
#
# Corre DENTRO del contenedor `copia` (red frc-nube, sin puertos publicados), lanzado cada
# 10 min por el timer de systemd del host (deploy/nube/systemd/). Al local solo lo LEE, con
# el usuario nube_copia por la malla.
#
# Secretos (archivos en /run/secrets, nunca en variables ni en la línea de comandos):
#   local_dsn      postgres://nube_copia:...@<ip-malla-local>:5432/<base>
#   pg_superclave  clave del superusuario del Postgres de la nube
# Variables (las pone el compose): NUBE_PG_HOST (postgres), TRABAJO (/nube-tmp, en el volumen cifrado).
# Listas de exclusión: /nube/exclusiones.txt (generada desde copia-exclusiones.ts; la prueba
# test:nube-init falla si se desincroniza).
#
# Toda salida que no sea «copia activa» deja `nube_estado.alerta` (la ve la barra de la app y
# el monitoreo) y termina con código distinto de 0 (el timer queda en «failed» en journald).
# Con el local apagado (no responde y sin latido del worker) no se alerta: se anota local=apagado.
set -euo pipefail
S=${SECRETOS:-/run/secrets}
TRABAJO=${TRABAJO:-/nube-tmp}
EXCL=${EXCLUSIONES:-/nube/exclusiones.txt}
leer() { [ -s "$S/$1" ] || { echo "falta el secreto $1" >&2; exit 2; }; tr -d '\n' < "$S/$1"; }

export PGHOST=${NUBE_PG_HOST:-postgres} PGPORT=${NUBE_PG_PORT:-5432} PGUSER=${NUBE_PG_SUPERUSUARIO:-postgres}
PGPASSWORD=$(leer pg_superclave); export PGPASSWORD
LOCAL_DSN=$(leer local_dsn)

# Una sola copia a la vez: si el ciclo anterior sigue (dump lento), este no arranca.
exec 9>"$TRABAJO/copiar.lock"
flock -n 9 || { echo "otra copia sigue corriendo: se salta este ciclo" >&2; exit 0; }

q() { psql -d "$1" -X -v ON_ERROR_STOP=1 -Atq -c "$2"; }
estado() { q nube_bandeja "INSERT INTO nube_estado (clave, valor) VALUES ('$1', \$v\$$2\$v\$) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor"; }
hora() { date +'%Y-%m-%d %H:%M'; }
alerta() {
  echo "ALERTA: $1" >&2
  estado alerta "$1" || true
  estado alerta_hora "$(hora)" || true
}
avisado=""
dump=""
# Cualquier fallo no previsto (set -e) también deja alerta. Y el dump nunca queda en disco.
trap 'rc=$?; rm -f "$dump"; if [ $rc -ne 0 ] && [ -z "$avisado" ]; then alerta "la copia falló (código $rc): ver journalctl -u frc-nube-copia"; fi' EXIT

activa=$(q nube_bandeja "SELECT valor FROM nube_estado WHERE clave='copia_activa'" || true)
if [ "$activa" = "copia_a" ]; then destino=copia_b; else destino=copia_a; fi

# ¿Está prendido el local? Responde por la malla o el worker dio señales en los últimos 10 min.
latido=$(q nube_bandeja "SELECT CASE WHEN valor::timestamptz > now() - interval '10 minutes' THEN 'si' ELSE 'no' END FROM nube_estado WHERE clave='latido_local'" || true)
if ! pg_isready -q -d "$LOCAL_DSN" -t 10; then
  if [ "$latido" = "si" ]; then
    avisado=1; alerta "el local está prendido (el worker trae pedidos) pero su base no responde por la malla"; exit 1
  fi
  estado local apagado
  echo "local apagado o sin malla y sin latido: sin copia, sin alerta"
  avisado=1; exit 0
fi
estado local prendido

dump=$(mktemp "$TRABAJO/dump.XXXXXX")
args=()
while read -r tipo valor; do
  [ "$tipo" = "tabla" ] && args+=(--exclude-table-data="public.$valor")
done < "$EXCL"
nice -n 10 ionice -c3 pg_dump -d "$LOCAL_DSN" -Fc --no-owner --no-privileges "${args[@]}" -f "$dump"

# La copia inactiva no la usa nadie: la app ya siguió al puntero. Por las dudas, se cortan sesiones.
q postgres "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$destino'" >/dev/null
q postgres "DROP DATABASE IF EXISTS $destino"
q postgres "CREATE DATABASE $destino"
q postgres "REVOKE ALL ON DATABASE $destino FROM PUBLIC"
nice -n 10 pg_restore -d "$destino" --no-owner --no-privileges --exit-on-error "$dump"
rm -f "$dump"

while read -r tipo valor; do
  [ "$tipo" = "columna" ] && q "$destino" "UPDATE \"${valor%%.*}\" SET \"${valor##*.}\" = NULL"
done < "$EXCL"

# Verificación: tablas excluidas vacías, hay ventas y la imagen conoce la última migración.
while read -r tipo valor; do
  if [ "$tipo" = "tabla" ]; then
    n=$(q "$destino" "SELECT count(*) FROM \"$valor\"" 2>/dev/null || echo 0)
    if [ "$n" != "0" ]; then avisado=1; alerta "la tabla excluida $valor llegó con $n filas: no se activa"; exit 1; fi
  fi
done < "$EXCL"
ventas=$(q "$destino" "SELECT count(*) FROM ventas")
ultima=$(q "$destino" "SELECT max(timestamp) FROM typeorm_migrations")
if [ "${ventas:-0}" -le 0 ]; then avisado=1; alerta "la copia llegó sin ventas: no se activa"; exit 1; fi
imagen=$(q nube_bandeja "SELECT valor FROM nube_estado WHERE clave='migracion_imagen'" || true)
if [ -n "$imagen" ] && [ "${ultima:-0}" -gt "$imagen" ]; then
  avisado=1; alerta "nube desactualizada: la copia trae la migración $ultima y la imagen llega a $imagen (no se activa)"; exit 1
fi

q "$destino" "REVOKE ALL ON SCHEMA public FROM PUBLIC; GRANT CONNECT ON DATABASE $destino TO nube_lectura; GRANT USAGE ON SCHEMA public TO nube_lectura; GRANT SELECT ON ALL TABLES IN SCHEMA public TO nube_lectura; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO nube_lectura"
estado copia_activa "$destino"
estado copia_hora "$(TZ=America/Asuncion hora)"
if [ -z "$imagen" ]; then
  # Primer ciclo, con la app todavía apagada: no hay con qué comparar. La app anota su versión al arrancar.
  alerta "primer ciclo: la imagen todavía no anotó su versión; se compara desde el próximo"
  avisado=1
else
  q nube_bandeja "DELETE FROM nube_estado WHERE clave IN ('alerta','alerta_hora')"
  avisado=1
fi
echo "copia activa: $destino ($ventas ventas, migración $ultima)"
