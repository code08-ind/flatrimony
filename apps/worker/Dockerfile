# apps/worker/Dockerfile — the worker Cloud Run Job (docs/03 §9.1, ADR-0006). Multi-stage, non-root.
# Cloud Scheduler starts it with the argument `tick` or `daily` (infra/terraform/modules/platform, used by envs/staging and envs/prod).
FROM node:26-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
# Node 25+ no longer ships corepack: install it, then pnpm comes from package.json's packageManager.
RUN npm install -g corepack@0.37.0 && corepack enable
WORKDIR /repo

FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile --filter @flatrimony/worker...
RUN pnpm turbo run build --filter=@flatrimony/worker
RUN pnpm deploy --filter=@flatrimony/worker --prod --legacy /out

FROM gcr.io/distroless/nodejs26-debian13 AS runtime
WORKDIR /app
COPY --from=build /out .
USER nonroot
ENV NODE_ENV=production
ENTRYPOINT ["/nodejs/bin/node", "dist/main.js"]
CMD ["tick"]
