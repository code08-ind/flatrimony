#!/usr/bin/env bash
# Runs the CI checks that catch most failures, locally, before a push (`pnpm check`).
#
#   pnpm check            static checks + database checks against the running local stack
#   pnpm check --static   static checks only (no database needed)
#   pnpm check --fresh    resets the local database first (wipes local data!), so the database
#                         checks run on the same clean state as CI (only the seed, one admin)
#
# Mirrors .github/workflows/ci.yml (setup-and-static, db, infra fmt) and migration-safety.yml.
# Not covered here: the E2E journeys, the security scans and the image builds (run in CI).
set -euo pipefail
cd "$(dirname "$0")/.."

mode=all
for arg in "$@"; do
  case "$arg" in
    --static) mode=static ;;
    --fresh) mode=fresh ;;
    *) echo "unknown option: $arg" >&2; exit 2 ;;
  esac
done

step() { printf '\n\033[1m== %s\033[0m\n' "$1"; }

step 'Format'
pnpm format:check

step 'Build, typecheck, lint, unit tests'
pnpm turbo run build typecheck lint test

step 'Script tests'
node --test scripts/*.test.mjs

step 'Migration safety (against origin/main)'
git fetch -q origin main
node scripts/check-migration-safety.mjs --base origin/main

if command -v terraform >/dev/null; then
  step 'Terraform fmt'
  terraform fmt -check -recursive infra/terraform
fi

[ "$mode" = static ] && { printf '\nStatic checks passed.\n'; exit 0; }

if ! (exec 3<>/dev/tcp/127.0.0.1/54322) 2>/dev/null; then
  printf '\nThe local database is not running: start it with `pnpm db:start` (Docker must be\n' >&2
  printf 'running), or run `pnpm check --static`.\n' >&2
  exit 1
fi

if [ "$mode" = fresh ]; then
  step 'Reset the local database (migrations + seed)'
  pnpm exec supabase db reset
fi

if [ "$mode" != fresh ]; then
  trap 'printf "\nA database check failed. The local database may differ from CI (extra admins, demo\nmembers, migrations from another branch); rerun with --fresh (wipes local data) to compare.\n" >&2' ERR
fi

step 'pgTAP tests'
pnpm exec supabase test db

step 'Generated DB types match the migrations'
pnpm --filter @flatrimony/db-types generate
git diff --exit-code packages/db-types/src/db.ts

step 'API and worker integration tests (Postgres)'
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres
pnpm --filter @flatrimony/api test:integration
pnpm --filter @flatrimony/worker test:integration

if [ "$mode" != fresh ]; then
  printf '\nAll checks passed. The local database may hold data CI does not (extra admins,\n'
  printf 'demo members); run `pnpm check --fresh` before pushing database changes.\n'
else
  printf '\nAll checks passed.\n'
fi
