# Gourmet Nube (PLAN-nube-fase0.md, 3.4): la misma app en modo cloud-readonly, sin pantalla.
# Se construye en CI (job nube-imagen de release.yml), NO en la VM (disco al 84 %).
#   docker build -f deploy/nube/Dockerfile -t frc-gourmet-nube .
#
# Versiones (auditoría 24/12, punto 6):
# - La app corre sobre el Node que trae Electron 24 (18.14), igual que en Don Franco. Subir el Node
#   del contenedor no cambia eso: la etapa final NO tiene Node instalado (solo el binario de
#   Electron). Subir Electron es un cambio de toda la app (local incluido) y va aparte (deuda anotada
#   en el plan, sección 15).
# - El Node de la etapa de build (20, dentro de lo que permite `engines` <21) no llega a la imagen final.
# - Base Debian 12 fijada por versión; quien publica fija además el digest (RUNBOOK, sección 6).
FROM node:20.18.1-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --omit=optional --no-audit --no-fund
COPY . .
RUN npm run electron:serve-tsc && npx ng build --configuration production --base-href ./
# main.js carga ./src/**/*.js (tsc los deja junto a los .ts): de src solo se borran los .ts.
# Electron es devDependency: se aparta, se podan las dependencias de desarrollo y se vuelve a poner.
RUN mv node_modules/electron /tmp/electron \
    && npm prune --omit=dev --legacy-peer-deps --no-audit --no-fund \
    && mv /tmp/electron node_modules/electron \
    && find src -name '*.ts' -delete \
    && rm -rf projects e2e scripts docs .git .github node_modules/.cache
# Sin el JS de src la app no carga (prueba de CI del 25/12: «Cannot find module ./src/app/database/database.service»).
RUN ls -la src/app/database | head -20 && test -f src/app/database/database.service.js && test -f main.js

FROM debian:12.8-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth tzdata ca-certificates \
      libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2 libsecret-1-0 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -M -d /tmp -s /usr/sbin/nologin -u 1001 gourmet
WORKDIR /app
# Archivos de la app de root y de solo lectura: el proceso (uid 1001) no puede cambiarlos.
COPY --from=build /app /app
COPY deploy/nube/entrypoint.sh /entrypoint.sh
USER 1001
ENV FRC_MODO=cloud-readonly TZ=America/Asuncion HOME=/tmp NODE_ENV=production
VOLUME /data
EXPOSE 7070
# Sin curl: un GET /api/health por /dev/tcp. La puerta de Access deja pasar solo este pedido local.
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --retries=3 \
  CMD bash -c 'exec 3<>/dev/tcp/127.0.0.1/${FRC_PUERTO:-7070} && printf "GET /api/health HTTP/1.0\r\n\r\n" >&3 && head -1 <&3 | grep -q " 200 "'
ENTRYPOINT ["/entrypoint.sh"]
