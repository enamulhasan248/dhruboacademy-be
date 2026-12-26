#!/usr/bin/env bash
# One command: start MySQL 8.4, build the schema from Prisma + the SQL files,
# run the edge-case suite.   ./tools/test-db.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export TEST_DATABASE_URL="${TEST_DATABASE_URL:-mysql://root:root@127.0.0.1:3307/edtech_test}"
export DATABASE_URL="${DATABASE_URL:-$TEST_DATABASE_URL}"

docker compose up -d --wait mysql
mkdir -p .tmp

# Windows: python3 may be the Store stub, and stdout is cp1252 + CRLF; force UTF-8 and LF.
PY=python3; "$PY" -c '' 2>/dev/null || PY=python
py() { PYTHONUTF8=1 "$PY" "$@" | tr -d '\r'; }

py tools/check_schema.py

# Prisma 7 uses --to-schema; Prisma 6 used --to-schema-datamodel.
if ! npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script > .tmp/000_init.sql 2>/dev/null; then
  npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script > .tmp/000_init.sql
fi

# Make sure the generated audit triggers match the current schema.
py tools/gen_audit_triggers.py > .tmp/002_check.sql
if ! diff -q .tmp/002_check.sql <(tr -d '\r' < prisma/sql/002_audit_triggers.sql) >/dev/null; then
  echo "002_audit_triggers.sql is stale: run python3 tools/gen_audit_triggers.py > prisma/sql/002_audit_triggers.sql"
  exit 1
fi

node tools/apply-sql.mjs .tmp/000_init.sql prisma/sql/001_rules.sql prisma/sql/002_audit_triggers.sql prisma/sql/003_new_items.sql prisma/sql/004_site_pages.sql prisma/sql/005_client_updates.sql prisma/sql/006_menu_permissions.sql prisma/sql/007_home_page.sql prisma/sql/008_staff_view.sql prisma/sql/009_pricing_access.sql prisma/sql/010_bkash_payments.sql prisma/sql/011_home_page_access.sql
node test/edge-cases.test.mjs
