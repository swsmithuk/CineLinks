#!/usr/bin/env bash
# Applies the Supabase migrations to a throwaway local PostgreSQL (with a small
# stand-in for Supabase's roles and auth schema) and runs the security tests.
# Needs PostgreSQL 15+ installed (apt-get install postgresql). Nothing is kept.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
bin="$(ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)"
dir="$(mktemp -d /var/tmp/cinelinks-db.XXXX)"
port=5498
chown postgres "$dir" 2>/dev/null || true
run() { if [ "$(id -u)" = 0 ]; then su postgres -c "$*"; else bash -c "$*"; fi; }
run "$bin/initdb -D $dir/data -A trust -U postgres" > /dev/null
run "$bin/pg_ctl -D $dir/data -o '-p $port -k $dir' -l $dir/log -w start" > /dev/null
trap 'run "$bin/pg_ctl -D $dir/data -m immediate stop" > /dev/null; rm -rf "$dir"' EXIT
export PGOPTIONS="-c client_min_messages=warning"
psql=(psql -h "$dir" -p "$port" -U postgres -v ON_ERROR_STOP=1 -q)
"${psql[@]}" -c "create database t" > /dev/null
"${psql[@]}" -d t -f "$here/supabase/tests/supabase-shim.sql" > /dev/null
for m in "$here"/supabase/migrations/*.sql; do "${psql[@]}" -d t -f "$m" > /dev/null; done
# Applying the migrations twice must work too (they are re-runnable).
for m in "$here"/supabase/migrations/*.sql; do "${psql[@]}" -d t -f "$m" > /dev/null; done
for t in security social competition; do PGOPTIONS="" "${psql[@]}" -tA -d t -f "$here/supabase/tests/$t.sql" 2>&1 | sed -n "s/^psql:[^ ]* NOTICE:  /  /p; /ERROR\|FAILED\|passed/p"; done
