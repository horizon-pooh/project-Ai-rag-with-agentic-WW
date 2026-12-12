# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY search-api/src ./search-api/src
COPY console-api/src ./console-api/src
COPY shared/src ./shared/src
RUN npm run build

FROM node:24-bookworm-slim AS console-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/index.html frontend/tsconfig.json frontend/vite.config.ts ./
COPY frontend/src ./src
RUN npm run build

FROM node:24-bookworm-slim AS production-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

FROM node:24-bookworm-slim AS runtime-base
ENV NODE_ENV=production
WORKDIR /app
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY --from=build /app/dist ./dist
COPY deploy/docker-start.mjs ./deploy/docker-start.mjs
USER node
STOPSIGNAL SIGTERM
CMD ["node", "deploy/docker-start.mjs"]

FROM runtime-base AS console-migration
# Migration tooling is a dev dependency and is shipped only in this image.
COPY --from=build /app/node_modules ./node_modules
COPY migrations-console ./migrations-console
RUN node --input-type=module -e "await import('./dist/shared/src/database/migrations.js')"

FROM runtime-base AS search-api

FROM runtime-base AS console-api
CMD ["node", "dist/console-api/src/scripts/start-console-container.js"]

FROM nginx:alpine AS console-frontend
COPY --from=console-build /app/frontend/dist/ /srv/www/console/
COPY deploy/console-frontend.nginx.conf /etc/nginx/console.conf.template
COPY deploy/start-console-frontend.sh /usr/local/bin/start-console-frontend
USER nginx
ENTRYPOINT ["sh", "/usr/local/bin/start-console-frontend"]

FROM runtime-base AS runtime
COPY --from=console-build /app/frontend/dist ./frontend/dist
