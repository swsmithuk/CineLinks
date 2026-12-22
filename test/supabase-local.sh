#!/usr/bin/env bash
# Starts a local stand-in for Supabase for the account tests: PostgreSQL with
# the migrations, the real PostgREST (download it to $PGRST_BIN), and
# test/mock-supabase.mjs on http://127.0.0.1:54321. Stop with: test/supabase-local.sh stop
#   PGRST_BIN=/path/to/postgrest test/supabase-local.sh
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
dir=/var/tmp/cinelinks-supabase
port=5497
bin="$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)"
run() { if [ "$(id -u)" = 0 ]; then su postgres -c "$*"; else bash -c "$*"; fi; }
if [ "${1:-}" = stop ]; then
  pkill -f mock-supabase.mjs || true; pkill -f "postgrest $dir" || true
  run "$bin/pg_ctl -D $dir/data -m immediate stop" > /dev/null 2>&1 || true
  rm -rf "$dir"; exit 0
fi
"$0" stop
mkdir -p "$dir"; chown postgres "$dir" 2>/dev/null || true
run "$bin/initdb -D $dir/data -A trust -U postgres" > /dev/null
run "$bin/pg_ctl -D $dir/data -o '-p $port -k $dir' -l $dir/log -w start" > /dev/null
export PGOPTIONS="-c client_min_messages=warning"
psql=(psql -h "$dir" -p "$port" -U postgres -v ON_ERROR_STOP=1 -q)
"${psql[@]}" -c "create database t"
"${psql[@]}" -d t -f "$here/supabase/tests/supabase-shim.sql"
for m in "$here"/supabase/migrations/*.sql; do "${psql[@]}" -d t -f "$m"; done
"${psql[@]}" -d t -c "create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;"
secret="local-test-secret-$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)"
cat > "$dir/pgrst.conf" <<EOF
db-uri = "postgres://authenticator@/t?host=$dir&port=$port"
db-schemas = "public"
db-anon-role = "anon"
jwt-secret = "$secret"
server-host = "127.0.0.1"
server-port = 54322
EOF
nohup "${PGRST_BIN:-postgrest}" "$dir/pgrst.conf" > "$dir/pgrst.log" 2>&1 &
PGHOST="$dir" PGPORT=$port JWT_SECRET="$secret" nohup node "$here/test/mock-supabase.mjs" > "$dir/mock.log" 2>&1 &
sleep 2
curl -sf -o /dev/null -H "apikey: sb_publishable_test" "http://127.0.0.1:54321/rest/v1/rpc/public_profiles" && echo "local Supabase ready on http://127.0.0.1:54321"
