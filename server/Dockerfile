# syntax=docker/dockerfile:1
# SafarLink API server: TypeScript build -> slim Node runtime with production deps only.

ARG NODE_VERSION=22

# ---- build: full install + tsc -> dist/ ----
FROM node:${NODE_VERSION}-slim AS build
WORKDIR /app
# pnpm version comes from package.json "packageManager" (pnpm@10.14.0).
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN corepack install && pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

# ---- deps: production node_modules only ----
FROM node:${NODE_VERSION}-slim AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml ./
RUN corepack install && pnpm install --frozen-lockfile --prod

# ---- runtime ----
FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
    PORT=5000
WORKDIR /app
COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
# swagger-jsdoc reads JSDoc from ./routes/*.ts at runtime (config/swagger.ts), so ship
# the route sources alongside dist/ to keep /api-docs populated.
COPY --from=build --chown=node:node /app/routes ./routes
USER node
EXPOSE 5000
# Ready = MongoDB and Redis reachable (GET /ready).
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5000)+'/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
