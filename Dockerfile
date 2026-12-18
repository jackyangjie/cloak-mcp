FROM node:24-bookworm-slim AS build

WORKDIR /app

COPY package.json ./
RUN npm install --no-audit --no-fund

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    CLOAK_API_HOST=0.0.0.0 \
    CLOAK_API_PORT=8790 \
    CLOAK_RENDER_EXECUTABLE=/usr/bin/chromium \
    CLOAK_RENDER_HEADLESS=true

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        chromium \
        curl \
        fonts-liberation \
        fonts-noto-color-emoji \
        xauth \
        xvfb \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY run.sh run-http.sh ./
RUN chmod +x run.sh run-http.sh

EXPOSE 8790
VOLUME ["/root/.cloakbrowser"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -fsS "http://127.0.0.1:${CLOAK_API_PORT}/health" || exit 1

CMD ["./run-http.sh"]
