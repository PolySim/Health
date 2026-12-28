#!/usr/bin/env bash
# Cluster local éphémère, sans lire DATABASE_URL de l'utilisateur.
set -euo pipefail
cd "$(dirname "$0")/.."
PG_BIN=${PG_BIN:-$(pg_config --bindir)}
port=${CADENCE_TEST_PG_PORT:-55432}
[[ "$port" =~ ^[0-9]+$ ]] || exit 2
root=$(mktemp -d /tmp/cadence-media.XXXXXX)
app_pid=
worker_pid=
cleanup() {
  if [[ -n "$worker_pid" ]]; then kill "$worker_pid" 2>/dev/null || true; fi
  if [[ -n "$app_pid" ]]; then kill "$app_pid" 2>/dev/null || true; wait "$app_pid" 2>/dev/null || true; fi
  "$PG_BIN/pg_ctl" -D "$root/data" -m fast -w stop >/dev/null 2>&1 || true
  rm -rf "$root"
}
trap cleanup EXIT
"$PG_BIN/initdb" -D "$root/data" -A trust --encoding=UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$root/data" -l "$root/pg.log" -o "-h 127.0.0.1 -p $port -k $root" -w start >/dev/null
export DATABASE_URL="postgres://127.0.0.1:$port/postgres"
unset PGUSER PGHOST PGPORT PGPASSWORD PGDATABASE
export CADENCE_TEST_PG_PORT="$port"
export WORKSPACE_TEST_PG_SOCKET="$root" CIQUAL_TEST_SOCKET="$root" EXPORT_TEST_PG_SOCKET="$root"
export CADENCE_AUTH_TEST_DATABASE_URL="postgres://127.0.0.1:$port/cadence_invite_test"
export BETTER_AUTH_URL="http://127.0.0.1:3121"
export BETTER_AUTH_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(48).toString("base64url"))')"
export REGISTRATION=open ALLOW_DEMO=true

for database in cadence_export_test cadence_invite_test ciqual_test; do
  "$PG_BIN/createdb" -h "$root" -p "$port" "$database"
done
DATABASE_URL="postgres://127.0.0.1:$port/cadence_export_test" pnpm migrate
DATABASE_URL="$CADENCE_AUTH_TEST_DATABASE_URL" pnpm migrate
pnpm test

if [[ "${1:-}" == '--e2e' ]]; then
  "$PG_BIN/createdb" -h "$root" -p "$port" cadence_media_test
  export DATABASE_URL="postgres://127.0.0.1:$port/cadence_media_test"
  export NITRO_HOST=127.0.0.1 NITRO_PORT=${CADENCE_E2E_PORT:-3129}
  [[ "$NITRO_PORT" =~ ^[1-9][0-9]{0,4}$ && "$NITRO_PORT" != 3121 && "$NITRO_PORT" -le 65535 ]] || { printf '%s\n' 'Port HTTP de recette invalide (3121 réservé).' >&2; exit 2; }
  export PLAYWRIGHT_BASE_URL="http://127.0.0.1:$NITRO_PORT" BETTER_AUTH_URL="http://127.0.0.1:$NITRO_PORT"
  smtp_port=${CADENCE_TEST_SMTP_PORT:-5125}
  mailpit_port=${CADENCE_TEST_MAILPIT_PORT:-5825}
  s3_port=${CADENCE_TEST_S3_PORT:-5833}
  for service_port in "$smtp_port" "$mailpit_port" "$s3_port"; do
    [[ "$service_port" =~ ^[1-9][0-9]{0,4}$ && "$service_port" != 3121 && "$service_port" -le 65535 ]] || exit 2
  done
  export SMTP_URL="smtp://127.0.0.1:$smtp_port" PLAYWRIGHT_MAILPIT_URL="http://127.0.0.1:$mailpit_port"
  export R2_ENDPOINT="http://127.0.0.1:$s3_port" R2_EXPORT_BUCKET=cadence-exports-local R2_MEDIA_BUCKET=cadence-media-local
  export R2_ACCESS_KEY_ID=cadence-fixture-export R2_SECRET_ACCESS_KEY=cadence-fixture-export-secret
  export R2_MEDIA_ACCESS_KEY_ID=cadence-fixture-media R2_MEDIA_SECRET_ACCESS_KEY=cadence-fixture-media-secret
  export MEDIA_TEST_PG_SOCKET="$root" MEDIA_TEST_S3_ORIGIN="$R2_ENDPOINT"
  export MEDIA_TEST_S3_BUCKET="$R2_MEDIA_BUCKET"
  export MEDIA_TEST_S3_KEY="$R2_MEDIA_ACCESS_KEY_ID" MEDIA_TEST_S3_SECRET="$R2_MEDIA_SECRET_ACCESS_KEY"
  pnpm local:setup --buckets-only "$s3_port"
  pnpm migrate
  pnpm build
  if curl --silent --connect-timeout 1 "$PLAYWRIGHT_BASE_URL/api/health" >/dev/null; then
    printf '%s\n' 'Port HTTP de recette déjà occupé.' >&2; exit 1
  fi
  node .output/server/index.mjs >"$root/app.log" 2>&1 &
  app_pid=$!
  for _ in {1..30}; do
    if curl --silent --fail "$PLAYWRIGHT_BASE_URL/api/health" >/dev/null; then break; fi
    if ! kill -0 "$app_pid" 2>/dev/null; then printf '%s\n' 'Processus HTTP arrêté avant le démarrage.' >&2; exit 1; fi
    sleep 1
  done
  curl --silent --fail "$PLAYWRIGHT_BASE_URL/api/health" >/dev/null
  node --import tsx scripts/export-worker.ts --watch >"$root/worker.log" 2>&1 &
  worker_pid=$!
  shift # les arguments restants sont transmis à Playwright (--grep, --project, etc.)
  CADENCE_EXPORT_E2E=true pnpm e2e "$@"
fi
