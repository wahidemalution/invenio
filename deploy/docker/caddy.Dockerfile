# syntax=docker/dockerfile:1
# Builds the SPA and serves it from Caddy as a non-root user.
FROM node:24.21.0-bookworm-slim AS web
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM caddy:2.11.9-alpine
# Security fixes published after the base image was built.
RUN apk upgrade --no-cache
RUN addgroup -S -g 10001 caddy-app && adduser -S -u 10001 -G caddy-app caddy-app \
 && mkdir -p /data /config && chown -R caddy-app:caddy-app /data /config
COPY Caddyfile /etc/caddy/Caddyfile
COPY deploy/caddy/Caddyfile.prod /etc/caddy/Caddyfile.prod
COPY --from=web /app/dist /srv
USER caddy-app
EXPOSE 8443
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8081/ || exit 1
