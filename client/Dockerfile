# syntax=docker/dockerfile:1
# SafarLink web client: Vite build -> static files served by nginx.

# ---- build ----
FROM node:22-slim AS build
WORKDIR /app
# client/package.json has no "packageManager" pin, so pin pnpm 10 here.
ARG PNPM_VERSION=10.14.0
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

COPY package.json pnpm-lock.yaml ./
# pnpm 10 blocks dependency build scripts by default. The checked-in pnpm-workspace.yaml
# still has the unanswered `allowBuilds` placeholders, so the image writes its own:
# esbuild's postinstall (binary check) runs, @clerk/shared's (telemetry notice) is skipped.
RUN printf 'onlyBuiltDependencies:\n  - esbuild\nignoredBuiltDependencies:\n  - "@clerk/shared"\n' > pnpm-workspace.yaml \
 && pnpm install --frozen-lockfile

COPY . .

# Vite inlines VITE_* at build time, so they are build args, not runtime env.
# The publishable/browser keys are public by design; never pass server secrets here.
ARG VITE_CLERK_PUBLISHABLE_KEY=""
ARG VITE_GOOGLE_MAPS_API_KEY=""
ARG VITE_SERVER_URL="http://localhost:5000"
ARG VITE_CHATBOT_URL="http://localhost:8000"
ENV VITE_CLERK_PUBLISHABLE_KEY=${VITE_CLERK_PUBLISHABLE_KEY} \
    VITE_GOOGLE_MAPS_API_KEY=${VITE_GOOGLE_MAPS_API_KEY} \
    VITE_SERVER_URL=${VITE_SERVER_URL} \
    VITE_CHATBOT_URL=${VITE_CHATBOT_URL}
# `vite build` only (not `pnpm build`, which also runs `tsc -b`): type errors are caught
# by `pnpm -C client build` / CI, the image just needs the bundle.
RUN pnpm exec vite build

# ---- runtime ----
FROM nginx:alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
