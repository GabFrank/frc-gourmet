#!/usr/bin/env bash
# Nube fase 0: prueba de los contenedores de la nube, de punta a punta, con secretos de PRUEBA.
# La corre el workflow .github/workflows/nube-contenedores.yml y sirve igual para el «ensayo»
# manual en una VM con docker (sin sudo, el usuario en el grupo docker):
#   deploy/nube/ci/probar.sh
#
# Pasos:
#  0. Imagen: usa $IMAGEN (frc-nube:ci); si no existe y CONSTRUIR=1 (por defecto), la construye.
#  1. Secretos de prueba (hexadecimal aleatorio), CA y certificado de cf-falso, llaves y JWT de prueba.
#  2. Postgres de la nube + Postgres «local» con datos de ejemplo (local-ejemplo.sql).
#  3. init.sh DOS veces (idempotente): roles, bases, tablas de la bandeja, rol de lectura read-only.
#  4. Ciclo 1 de copiar.sh: copia_a activa, tablas normales con datos, excluidas vacías, columnas
#     sensibles en NULL, alerta «primer ciclo», nube_lectura lee y no escribe.
#  5. gourmet (la imagen) apuntado a la copia: healthy, /api/health interno 200, anota
#     migracion_imagen, y la puerta de Access (cf-falso hace de Cloudflare) con curl desde la red.
#  6. Ciclo 2: copia_b activa, alerta borrada y la app sigue al puntero.
#  7. Ciclo 3 con una migración más nueva que la imagen en el local: NO se activa, queda la alerta.
#
# Variables: COMPOSE_PROJECT_NAME (frc-nube-ci), DIR_TMP (mktemp -d), IMAGEN (frc-nube:ci),
#   IMAGEN_NODE (node:20.18.1-bookworm), CONSTRUIR (1), MANTENER (0: con 1 no baja nada al final).
# Sale con 0 si pasa todo; si algo falla, muestra los logs y sale con 1. Siempre limpia
# (docker compose down -v y la carpeta temporal), salvo MANTENER=1.
set -euo pipefail

AQUI=$(cd "$(dirname "$0")" && pwd)
RAIZ=$(cd "$AQUI/../../.." && pwd)
export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-frc-nube-ci}
export IMAGEN=${IMAGEN:-frc-nube:ci}
export IMAGEN_NODE=${IMAGEN_NODE:-node:20.18.1-bookworm}
export UID_HOST GID_HOST
UID_HOST=$(id -u)
GID_HOST=$(id -g)
CONSTRUIR=${CONSTRUIR:-1}
MANTENER=${MANTENER:-0}
DIR_TMP_PROPIO=""
if [ -z "${DIR_TMP:-}" ]; then DIR_TMP=$(mktemp -d "${TMPDIR:-/tmp}/frc-nube-ci.XXXXXX"); DIR_TMP_PROPIO=1; fi
mkdir -p "$DIR_TMP"
DIR_TMP=$(cd "$DIR_TMP" && pwd)
export DIR_TMP

DC=(docker compose -f "$AQUI/docker-compose.ci.yml" -p "$COMPOSE_PROJECT_NAME")
pasaron=0
fallaron=0
ok() { pasaron=$((pasaron + 1)); echo "  ✓ $1"; }
# En GitHub Actions cada falla sale además como anotación (se lee por la API sin bajar el log).
anotar() { [ -n "${GITHUB_ACTIONS:-}" ] || return 0; local t; t=$(printf '%s' "$2" | sed 's/%/%25/g' | sed ':a;N;$!ba;s/\n/%0A/g'); echo "::error title=$1::$t"; }
mal() { fallaron=$((fallaron + 1)); echo "  ✗ $1" >&2; anotar "probar.sh" "$1"; }
check() { # check "nombre" "obtenido" "esperado"
  if [ "$2" = "$3" ]; then ok "$1"; else mal "$1 (obtuve «$2», esperaba «$3»)"; fi
}
paso() { echo; echo "== $*"; }
morir() { mal "$1"; exit 1; }

limpiar() {
  rc=$?
  if [ $rc -ne 0 ] || [ $fallaron -ne 0 ]; then
    echo; echo "== Logs (algo falló)"
    "${DC[@]}" logs --no-color --tail=200 gourmet cf-falso postgres 2>&1 | sed 's/^/    /' || true
    # GitHub muestra hasta 10 anotaciones por step: primero lo que más sirve (gourmet).
    local g
    g=$("${DC[@]}" ps -aq gourmet 2>/dev/null | head -1 || true)
    if [ -n "$g" ]; then
      anotar "gourmet estado" "$(docker inspect -f 'running={{.State.Running}} exit={{.State.ExitCode}} health={{if .State.Health}}{{.State.Health.Status}} {{json .State.Health.Log}}{{end}}' "$g" 2>&1 | cut -c1-3000 || true)"
      anotar "logs gourmet" "$("${DC[@]}" logs --no-color --tail=40 gourmet 2>&1 | cut -c1-250 || true) (fin de logs)"
      # Si la salida estándar viene vacía: los procesos vivos y el main.log de la app (userData = /data).
      anotar "gourmet adentro" "$(docker exec "$g" bash -c 'for c in /proc/[0-9]*/cmdline; do printf "%s: " "${c%/cmdline}"; tr "\0" " " < "$c" | cut -c1-160; echo; done; ls -la /data /data/logs 2>&1; tail -n 40 /data/logs/main.log 2>&1; find /tmp -maxdepth 3 -name main.log -exec tail -n 30 {} \; 2>&1; ls -la /app /app/src/app /app/src/app/database 2>&1 | head -60; find /app/src -name "*.js" | head -5; find /app/src -name "*.js" | wc -l' 2>&1 | cut -c1-250 || true)"
    fi
    for s in cf-falso postgres; do
      anotar "logs $s" "$("${DC[@]}" logs --no-color --tail=20 "$s" 2>&1 | cut -c1-200 || true)"
    done
  fi
  if [ "$MANTENER" = "1" ]; then
    echo "MANTENER=1: quedan el proyecto $COMPOSE_PROJECT_NAME y $DIR_TMP (bajar con: ${DC[*]} --profile tareas down -v)"
  else
    "${DC[@]}" --profile tareas down -v --remove-orphans >/dev/null 2>&1 || true
    if [ -n "$DIR_TMP_PROPIO" ]; then rm -rf "$DIR_TMP"; else rm -rf "$DIR_TMP/cf" "$DIR_TMP/secretos"; fi
  fi
  echo
  echo "Resultado: $pasaron pasaron, $fallaron fallaron"
  if [ $rc -eq 0 ] && [ $fallaron -ne 0 ]; then rc=1; fi
  exit $rc
}
trap limpiar EXIT

hex24() { if command -v openssl >/dev/null; then openssl rand -hex 24; else od -An -tx1 -N24 /dev/urandom | tr -d ' \n'; fi; }
# psql en los Postgres del compose (por el socket del contenedor, como superusuario).
pn() { "${DC[@]}" exec -T postgres psql -U postgres -X -v ON_ERROR_STOP=1 -Atq -d "$1" -c "$2"; }
pl() { "${DC[@]}" exec -T local psql -U postgres -X -v ON_ERROR_STOP=1 -Atq -d gourmet_local -c "$1"; }
copia() { "${DC[@]}" run --rm -T copia "$@"; }
# Código HTTP de un pedido desde la red del compose (desde cf-falso, afuera del contenedor de la app).
# http METODO RUTA [archivo.jwt]
http() {
  "${DC[@]}" exec -T -e M="$1" -e R="$2" -e T="${3:-}" cf-falso bash -c '
    a=(-s -o /dev/null -w "%{http_code}" --max-time 20 -X "$M")
    [ -n "$T" ] && a+=(-H "Cf-Access-Jwt-Assertion: $(cat "/w/$T")")
    [ "$M" = POST ] && a+=(-H "Content-Type: application/json" --data "{}")
    curl "${a[@]}" "http://gourmet:7070$R"' || true
}

paso "0. Imagen $IMAGEN"
command -v docker >/dev/null || morir "falta docker"
docker compose version >/dev/null || morir "falta docker compose v2"
if ! docker image inspect "$IMAGEN" >/dev/null 2>&1; then
  [ "$CONSTRUIR" = "1" ] || morir "no existe la imagen $IMAGEN (CONSTRUIR=0)"
  docker build -f "$RAIZ/deploy/nube/Dockerfile" -t "$IMAGEN" "$RAIZ"
fi
ok "imagen $IMAGEN"
# NODE_TLS_REJECT_UNAUTHORIZED es solo de esta prueba (ver docker-compose.ci.yml): nunca fuera de ci/.
if grep -rqs NODE_TLS_REJECT_UNAUTHORIZED --exclude-dir=ci --exclude=RUNBOOK.md "$RAIZ/deploy/nube"; then
  mal "NODE_TLS_REJECT_UNAUTHORIZED aparece fuera de deploy/nube/ci"
else
  ok "NODE_TLS_REJECT_UNAUTHORIZED solo en la prueba"
fi
# Por si quedó algo de una corrida anterior con el mismo nombre de proyecto.
"${DC[@]}" --profile tareas down -v --remove-orphans >/dev/null 2>&1 || true

paso "1. Secretos, certificados y JWT de prueba (en $DIR_TMP)"
chmod 755 "$DIR_TMP"
mkdir -p "$DIR_TMP/secretos" "$DIR_TMP/cf"
chmod 755 "$DIR_TMP/secretos" "$DIR_TMP/cf"
COPIA_CLAVE=$(hex24)
LECTURA_CLAVE=$(hex24)
for s in pg_superclave pg_local lectura_clave app_clave token_dispositivo; do hex24 > "$DIR_TMP/secretos/$s"; done
echo "$LECTURA_CLAVE" > "$DIR_TMP/secretos/lectura_clave"
echo "postgres://nube_copia:${COPIA_CLAVE}@local:5432/gourmet_local" > "$DIR_TMP/secretos/local_dsn"
# Solo de prueba: legibles para los uid de los contenedores (999 postgres, 1001 gourmet).
chmod 644 "$DIR_TMP"/secretos/*
docker run --rm --user "$UID_HOST:$GID_HOST" -e HOME=/tmp -v "$DIR_TMP/cf:/w" -v "$AQUI:/ci:ro" "$IMAGEN_NODE" bash -euc '
  cd /w
  openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 2 -subj "/CN=CA de prueba frc-nube-ci" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -keyout servidor.key -out servidor.csr -subj "/CN=prueba.cloudflareaccess.com" 2>/dev/null
  printf "subjectAltName=DNS:prueba.cloudflareaccess.com\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n" > ext.cnf
  openssl x509 -req -in servidor.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out servidor.crt -days 2 -extfile ext.cnf 2>/dev/null
  chmod 644 ca.crt
  node /ci/jwt-prueba.js generar /w prueba aud-prueba
'
for f in ca.crt servidor.crt jwks.json persona.jwt servicio.jwt otra-llave.jwt vencido.jwt aud-mala.jwt; do
  [ -s "$DIR_TMP/cf/$f" ] || morir "no se generó $f"
done
ok "secretos hex de prueba, CA, certificado de prueba.cloudflareaccess.com y JWT"

paso "2. Postgres de la nube y Postgres «local» de ejemplo"
"${DC[@]}" up -d --wait --wait-timeout 180 postgres local cf-falso
"${DC[@]}" exec -T local psql -U postgres -X -q -d gourmet_local -v copia_clave="$COPIA_CLAVE" -f - < "$AQUI/local-ejemplo.sql"
check "local: ventas con filas" "$(pl 'SELECT count(*) > 0 FROM ventas')" "t"
check "local: tablas excluidas con filas" "$(pl 'SELECT (SELECT count(*) FROM refresh_tokens) > 0 AND (SELECT count(*) FROM device_auth_codes) > 0')" "t"

paso "3. init.sh dos veces"
copia /nube/init/init.sh
copia /nube/init/init.sh || morir "la segunda corrida de init.sh falló (no es idempotente)"
ok "init.sh corrió dos veces"
check "bases de la nube" "$(pn postgres "SELECT string_agg(datname, ' ' ORDER BY datname) FROM pg_database WHERE datname IN ('copia_a','copia_b','nube_bandeja')")" "copia_a copia_b nube_bandeja"
check "roles sin privilegios" "$(pn postgres "SELECT string_agg(rolname || ':' || rolsuper::int || rolcreatedb::int || rolcreaterole::int, ' ' ORDER BY rolname) FROM pg_roles WHERE rolname IN ('nube_lectura','nube_app')")" "nube_app:000 nube_lectura:000"
check "nube_lectura read-only por defecto" "$(pn postgres "SELECT 'default_transaction_read_only=on' = ANY(rolconfig) FROM pg_roles WHERE rolname='nube_lectura'")" "t"
check "tablas de la bandeja" "$(pn nube_bandeja "SELECT string_agg(tablename, ' ' ORDER BY tablename) FROM pg_tables WHERE schemaname='public'")" "nube_auditoria nube_estado nube_sesion pedido_remoto"
check "bandeja cerrada" "$(pn nube_bandeja "SELECT valor FROM nube_estado WHERE clave='bandeja_abierta'")" "false"
check "una sola fila de bandeja_abierta" "$(pn nube_bandeja "SELECT count(*) FROM nube_estado")" "1"

verificar_copia() { # verificar_copia <base>
  local b=$1 n
  check "$b: productos copiados" "$(pn "$b" 'SELECT count(*) FROM productos')" "$(pl 'SELECT count(*) FROM productos')"
  check "$b: ventas copiadas" "$(pn "$b" 'SELECT count(*) FROM ventas')" "$(pl 'SELECT count(*) FROM ventas')"
  check "$b: typeorm_migrations copiada" "$(pn "$b" 'SELECT count(*) FROM typeorm_migrations')" "$(pl 'SELECT count(*) FROM typeorm_migrations')"
  while read -r tipo valor; do
    case "$tipo" in
      tabla)
        [ "$(pl "SELECT to_regclass('public.$valor') IS NOT NULL")" = "t" ] || continue
        check "$b: excluida $valor existe y está VACÍA" "$(pn "$b" "SELECT count(*) FROM \"$valor\"")" "0" ;;
      columna)
        n=$(pn "$b" "SELECT count(*) FROM \"${valor%%.*}\" WHERE \"${valor##*.}\" IS NOT NULL")
        check "$b: columna $valor limpiada (filas: $(pn "$b" "SELECT count(*) FROM \"${valor%%.*}\""))" "$n" "0" ;;
    esac
  done < "$RAIZ/deploy/nube/exclusiones.txt"
}

paso "4. Ciclo 1 de copiar.sh (primer ciclo)"
copia || morir "el primer ciclo de copiar.sh falló"
check "copia activa" "$(pn nube_bandeja "SELECT valor FROM nube_estado WHERE clave='copia_activa'")" "copia_a"
check "local anotado prendido" "$(pn nube_bandeja "SELECT valor FROM nube_estado WHERE clave='local'")" "prendido"
check "alerta de primer ciclo" "$(pn nube_bandeja "SELECT valor LIKE 'primer ciclo%' FROM nube_estado WHERE clave='alerta'")" "t"
verificar_copia copia_a
pl_lectura() { "${DC[@]}" exec -T -e PGPASSWORD="$LECTURA_CLAVE" postgres psql -h 127.0.0.1 -U nube_lectura -X -Atq -d copia_a -c "$1" 2>&1; }
check "nube_lectura lee la copia" "$(pl_lectura 'SELECT count(*) FROM productos')" "$(pl 'SELECT count(*) FROM productos')"
# No depende del idioma de los mensajes de Postgres (en español es «sólo lectura», con tilde):
# el INSERT tiene que dar ERROR y la tabla tiene que quedar igual.
antes=$(pn copia_a 'SELECT count(*) FROM productos')
salida=$(pl_lectura "INSERT INTO productos (nombre, precio) VALUES ('no', 1)" || true)
despues=$(pn copia_a 'SELECT count(*) FROM productos')
if [ "$antes" = "$despues" ] && printf '%s' "$salida" | grep -q 'ERROR'; then ok "nube_lectura no escribe ($(printf '%s' "$salida" | head -1 | cut -c1-80))"; else mal "nube_lectura pudo escribir (antes $antes, después $despues: $salida)"; fi
check "nube_lectura no entra a la bandeja" "$("${DC[@]}" exec -T -e PGPASSWORD="$LECTURA_CLAVE" postgres psql -h 127.0.0.1 -U nube_lectura -X -Atq -d nube_bandeja -c 'SELECT 1' >/dev/null 2>&1 && echo entra || echo no)" "no"

paso "5. gourmet (la imagen) apuntado a la copia"
"${DC[@]}" up -d gourmet
cid=$("${DC[@]}" ps -q gourmet)
salud=""
for _ in $(seq 1 60); do # hasta 5 min (start-period 90 s, interval 30 s)
  salud=$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo "?")
  [ "$salud" = "healthy" ] && break
  [ "$(docker inspect -f '{{.State.Running}}' "$cid")" = "true" ] || break
  sleep 5
done
check "healthcheck de la imagen" "$salud" "healthy"
[ "$salud" = "healthy" ] || exit 1
check "GET /api/health desde dentro del contenedor" \
  "$("${DC[@]}" exec -T gourmet bash -c 'exec 3<>/dev/tcp/127.0.0.1/7070 && printf "GET /api/health HTTP/1.0\r\n\r\n" >&3 && head -1 <&3 | tr -d "\r" | cut -d" " -f2')" "200"
imagen=""
for _ in $(seq 1 24); do
  imagen=$(pn nube_bandeja "SELECT valor FROM nube_estado WHERE clave='migracion_imagen'")
  [ -n "$imagen" ] && break
  sleep 5
done
if [ -n "$imagen" ] && [ "$imagen" -ge 1778380893207 ]; then ok "la app anotó migracion_imagen ($imagen)"; else mal "la app no anotó migracion_imagen («$imagen»)"; fi

# Diagnóstico: ¿la app llega a prueba.cloudflareaccess.com? Con fetch() del Electron de la imagen,
# lo mismo que usa la puerta (llavesAccessRemotas), y con el entorno del contenedor.
diag=$("${DC[@]}" exec -T gourmet env ELECTRON_RUN_AS_NODE=1 /app/node_modules/electron/dist/electron -e \
  "fetch('https://prueba.cloudflareaccess.com/cdn-cgi/access/certs').then(r=>{console.log(r.status);process.exit(0)},e=>{console.log('error: '+(e.cause&&e.cause.message||e.message));process.exit(0)})" 2>/dev/null | tr -d '\r' | tail -1 || true)
check "la imagen baja el JWKS falso con fetch() (DNS + TLS de la prueba)" "$diag" "200"

check "sin JWT → 403" "$(http GET /api/version)" "403"
check "/api/health desde afuera sin JWT → 403" "$(http GET /api/health)" "403"
check "/api/health desde afuera con X-Forwarded-For: 127.0.0.1 → 403" \
  "$("${DC[@]}" exec -T cf-falso curl -s -o /dev/null -w '%{http_code}' --max-time 20 -H 'X-Forwarded-For: 127.0.0.1' http://gourmet:7070/api/health || true)" "403"
check "JWT firmado con otra llave → 403" "$(http GET /api/version otra-llave.jwt)" "403"
check "JWT con kid desconocido → 403" "$(http GET /api/version kid-desconocido.jwt)" "403"
check "JWT vencido → 403" "$(http GET /api/version vencido.jwt)" "403"
check "aud distinto → 403" "$(http GET /api/version aud-mala.jwt)" "403"
check "iss distinto → 403" "$(http GET /api/version iss-malo.jwt)" "403"
check "persona válida en GET /api/version → 200" "$(http GET /api/version persona.jwt)" "200"
check "persona en /api/nube/pedidos/pendientes → 403" "$(http GET /api/nube/pedidos/pendientes persona.jwt)" "403"
check "persona en ruta fuera de la lista blanca → 404" "$(http GET /api/tienda/productos persona.jwt)" "404"
check "service token en POST /api/rpc → 403" "$(http POST /api/rpc servicio.jwt)" "403"
check "service token en /api/nube/pedidos/pendientes → 401 (pasa la puerta, falta el token de dispositivo)" \
  "$(http GET /api/nube/pedidos/pendientes servicio.jwt)" "401"
if [ "$diag" != "200" ] || [ "$(http GET /api/version persona.jwt)" != "200" ]; then
  echo "  ! La puerta no pudo bajar las llaves de cf-falso. Ver «[nube-acceso]» en los logs de gourmet" >&2
  echo "    y que el servicio gourmet de docker-compose.ci.yml tenga NODE_TLS_REJECT_UNAUTHORIZED=0." >&2
fi

paso "6. Ciclo 2: copia_b y la app sigue el puntero"
copia || mal "el segundo ciclo de copiar.sh falló"
check "copia activa" "$(pn nube_bandeja "SELECT valor FROM nube_estado WHERE clave='copia_activa'")" "copia_b"
check "alerta borrada" "$(pn nube_bandeja "SELECT count(*) FROM nube_estado WHERE clave IN ('alerta','alerta_hora')")" "0"
verificar_copia copia_b
sigue=no
for _ in $(seq 1 15); do # la app relee el puntero cada 30 s
  if "${DC[@]}" logs --no-color gourmet 2>&1 | grep -q '\[nube\] copia activa: copia_b'; then sigue=si; break; fi
  sleep 5
done
check "la app se pasó a copia_b" "$sigue" "si"
check "sigue sana" "$(docker inspect -f '{{.State.Health.Status}}' "$cid")" "healthy"

paso "7. Ciclo 3: el local trae una migración más nueva que la imagen"
pl "INSERT INTO typeorm_migrations (\"timestamp\", name) VALUES (9999999999999, 'MasNuevaQueLaImagen9999999999999')"
set +e
copia
rc=$?
set -e
check "copiar.sh sale con error" "$rc" "1"
check "la copia NO se activa" "$(pn nube_bandeja "SELECT valor FROM nube_estado WHERE clave='copia_activa'")" "copia_b"
check "alerta de nube desactualizada" "$(pn nube_bandeja "SELECT valor LIKE 'nube desactualizada%9999999999999%' FROM nube_estado WHERE clave='alerta'")" "t"
check "la app sigue sana" "$(docker inspect -f '{{.State.Health.Status}}' "$cid")" "healthy"
check "y sigue respondiendo con persona válida" "$(http GET /api/version persona.jwt)" "200"
