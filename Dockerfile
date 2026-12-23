# syntax=docker/dockerfile:1

# ── Build stage: install workspace deps + build both React clients ──────────
FROM node:22-bookworm-slim AS build
WORKDIR /app

RUN npm install -g pnpm@9.0.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/package.json
COPY client/display/package.json client/display/package.json
COPY client/mobile/package.json client/mobile/package.json
RUN pnpm install --frozen-lockfile

COPY client ./client
COPY server ./server
RUN pnpm build

# ── Runtime stage: server + built clients + yt-dlp only ─────────────────────
FROM node:22-bookworm-slim AS runtime
ARG TARGETARCH
ARG YTDLP_VERSION=latest

ENV NODE_ENV=production \
    HTTP_PORT=3000 \
    HTTPS_PORT=3443

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && case "$TARGETARCH" in \
         amd64) asset="yt-dlp_linux" ;; \
         arm64) asset="yt-dlp_linux_aarch64" ;; \
         *) echo "Unsupported TARGETARCH: $TARGETARCH" >&2; exit 1 ;; \
       esac \
    && if [ "$YTDLP_VERSION" = "latest" ]; then \
         url="https://github.com/yt-dlp/yt-dlp/releases/latest/download/${asset}"; \
       else \
         url="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/${asset}"; \
       fi \
    && curl -fsSL "$url" -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp

WORKDIR /app
RUN npm install -g pnpm@9.0.0

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/package.json
COPY client/display/package.json client/display/package.json
COPY client/mobile/package.json client/mobile/package.json
RUN pnpm install --prod --frozen-lockfile --filter server

COPY --from=build /app/server/src ./server/src
COPY --from=build /app/client/display/dist ./client/display/dist
COPY --from=build /app/client/mobile/dist ./client/mobile/dist
RUN mkdir -p /app/server/data /app/server/public/songs /app/certs

EXPOSE 3000 3443

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.HTTP_PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/src/index.js"]
