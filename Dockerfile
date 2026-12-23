# Imagen de producción de la API con el panel. Ver docs/despliegue.md.
FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
WORKDIR /app/api
RUN corepack enable
COPY api/package.json api/pnpm-lock.yaml ./

FROM base AS construir
RUN pnpm install --frozen-lockfile
COPY api/ ./
RUN pnpm tipos && pnpm build

FROM base AS dependencias
RUN pnpm install --frozen-lockfile --prod

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
ARG VERSION=sin-version
ENV NODE_ENV=production PORT=8787 VERSION=$VERSION
WORKDIR /app/api
COPY --from=dependencias /app/api/node_modules ./node_modules
COPY --from=construir /app/api/dist ./dist
COPY api/package.json ./
COPY panel/ /app/panel/
USER node
EXPOSE 8787
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO /dev/null http://127.0.0.1:8787/api/salud || exit 1
CMD ["node", "dist/index.js"]
