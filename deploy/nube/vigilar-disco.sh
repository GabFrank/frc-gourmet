#!/usr/bin/env bash
# Antes de cada copia (ExecStartPre de frc-nube-copia.service, en el host): si el disco de la VM
# o el del volumen cifrado pasa el 90 %, deja la alerta en nube_estado y corta la copia (un
# dump que llena el disco tumbaría también a Loom). Memoria de la VM sobre 80 %: solo alerta.
set -euo pipefail
TOPE=${TOPE_DISCO:-90}
alerta() {
  logger -t frc-nube -p user.err "ALERTA: $1"
  docker compose -f /opt/frc-nube/docker-compose.yml exec -T postgres \
    psql -U postgres -d nube_bandeja -X -q -c "INSERT INTO nube_estado (clave, valor) VALUES ('alerta', \$v\$$1\$v\$) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor" >/dev/null 2>&1 || true
}
for punto in / /var/lib/frc-nube; do
  uso=$(df --output=pcent "$punto" | tail -1 | tr -dc '0-9')
  if [ "${uso:-0}" -gt "$TOPE" ]; then alerta "disco $punto al ${uso} % (tope ${TOPE} %): copia suspendida"; exit 1; fi
done
mem=$(awk '/MemTotal/{t=$2}/MemAvailable/{a=$2}END{printf "%d", (t-a)*100/t}' /proc/meminfo)
if [ "${mem:-0}" -gt 80 ]; then alerta "memoria de la VM al ${mem} %"; fi
exit 0
