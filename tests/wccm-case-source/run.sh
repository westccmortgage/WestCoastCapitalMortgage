#!/usr/bin/env bash
set -euo pipefail
: "${CHROMIUM:?absolute Chromium path}" "${POSTGREST:?absolute PostgREST path}" "${PG_BIN:?absolute PostgreSQL bin directory}"
cd "$(dirname "$0")"
root=$(cd ../.. && pwd)
tmp=$(mktemp -d "$PWD/local.XXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
cp browser.py http.mjs "$tmp/"
cd "$tmp"
cp "$root/netlify/functions/mlo-application.mjs" intake.mjs
cp "$root/wccm-corporate/partner-with-us.html" partner.html
cp "$root/services/mlo-billing/supabase/migrations/20261227_wccm_intake.sql" base.sql
cp "$root/services/mlo-billing/supabase/migrations/20261228_wccm_case_source.sql" source.sql
cp "$root/services/mlo-billing/supabase/rollback/20261228_wccm_case_source.sql" rollback.sql
python3 browser.py
export WCCM_DISPOSABLE=yes
export PGPASSWORD=$(openssl rand -hex 24)
"$PG_BIN/initdb" -D db -U qa --no-locale -E UTF8 -A scram-sha-256 --pwfile=<(printf "%s\n" "$PGPASSWORD") >/dev/null
"$PG_BIN/pg_ctl" -D db -o "-k '' -p 54581 -h 127.0.0.1" -l "$tmp/test.log" start
trap '"$PG_BIN/pg_ctl" -D db stop && rm -rf -- "$tmp"' EXIT
node http.mjs
