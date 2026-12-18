# apps/api/Dockerfile — multi-stage, non-root, minimal (docs/03 §9.1).
# Pin base images by digest for production builds; Dependabot keeps them current.
FROM node:26-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# Node 25+ no longer ships corepack: install it, then pnpm comes from package.json's packageManager.
RUN npm install -g corepack@0.37.0 && corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter @flatrimony/api...
RUN pnpm turbo run build --filter=@flatrimony/api
RUN pnpm deploy --filter=@flatrimony/api --prod --legacy /out

FROM gcr.io/distroless/nodejs26-debian13 AS runtime
WORKDIR /app
COPY --from=build /out .
USER nonroot
ENV NODE_ENV=production
EXPOSE 8080
CMD ["dist/server.js"]
