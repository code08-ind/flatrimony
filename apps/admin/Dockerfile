# apps/admin/Dockerfile — Next.js standalone output (served only behind Cloudflare Access), non-root, minimal (docs/03 §9.1).
FROM node:26-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
# Node 25+ no longer ships corepack: install it, then pnpm comes from package.json's packageManager.
RUN npm install -g corepack@0.37.0 && corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter @flatrimony/admin...
RUN pnpm turbo run build --filter=@flatrimony/admin

FROM gcr.io/distroless/nodejs26-debian13 AS runtime
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=8080
# Standalone output keeps the monorepo layout: apps/admin/server.js plus a trimmed node_modules.
COPY --from=build /repo/apps/admin/.next/standalone ./
COPY --from=build /repo/apps/admin/.next/static ./apps/admin/.next/static
USER nonroot
EXPOSE 8080
CMD ["apps/admin/server.js"]
