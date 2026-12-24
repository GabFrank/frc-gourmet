# Gourmet Nube (PLAN-nube-fase0.md, 3.4): la misma app en modo cloud-readonly, sin pantalla.
# Electron + xvfb es el camino corto de la fase 0; el servidor sin Electron queda para la fase 1.
# Se construye desde la raíz del repo: docker build -f deploy/nube/Dockerfile -t frc-gourmet-nube .
FROM node:18-bookworm AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --omit=optional --no-audit --no-fund
COPY . .
RUN npm run electron:serve-tsc && npx ng build --configuration production --base-href ./

FROM node:18-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb xauth libgtk-3-0 libnss3 libasound2 libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libdrm2 ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1001 gourmet
WORKDIR /app
COPY --from=build --chown=gourmet /app /app
COPY --chown=gourmet deploy/nube/entrypoint.sh /entrypoint.sh
USER gourmet
ENV FRC_MODO=cloud-readonly ELECTRON_DISABLE_SANDBOX=1
VOLUME /data
EXPOSE 7070
ENTRYPOINT ["/entrypoint.sh"]
