#!/usr/bin/env python3
"""Generate prisma/sql/002_audit_triggers.sql from prisma/schema.prisma.

Every audited table gets three AFTER triggers (INSERT, UPDATE, DELETE) that
write one row to audit_logs with the old / new values of the columns that
changed. Columns come straight from the Prisma schema, so after any schema
change you re-run:

    python3 tools/gen_audit_triggers.py > prisma/sql/002_audit_triggers.sql

and paste the result into a new migration. Triggers are dropped and recreated,
so the file is safe to run again.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = ROOT / "prisma" / "schema.prisma"

SCALARS = {"String", "Int", "BigInt", "Boolean", "DateTime", "Decimal", "Json", "Float", "Bytes"}

# Noise that changes on every write and carries no meaning for a reviewer.
ALWAYS_IGNORE = {"updated_at", "lock_version"}

# table -> settings.  {R} becomes NEW or OLD.
#   course : SQL expression for audit_logs.course_id (CA-04 history)
#   target : SQL expression for audit_logs.target_user_id
#   row_id : SQL expression for audit_logs.row_id (default {R}.id)
#   redact : columns whose values are never written (only "changed")
#   omit   : large columns: recorded as changed, value left out
#   ignore : columns that never trigger an audit row on their own
ORDER_COURSE = "(SELECT course_id FROM orders WHERE id = {R}.order_id)"
ORDER_USER = "(SELECT user_id FROM orders WHERE id = {R}.order_id)"
AUDITED: dict[str, dict] = {
    "users": dict(course="NULL", target="{R}.id", redact={"password_hash"},
                  ignore={"failed_login_count", "locked_until", "last_login_at"}),
    "role_templates": dict(course="NULL", target="NULL", row_id="{R}.role"),
    "platform_settings": dict(course="NULL", target="NULL", row_id="{R}.setting_key"),
    "courses": dict(course="{R}.id", target="NULL"),
    "course_teachers": dict(course="{R}.course_id", target="{R}.user_id"),
    "content_nodes": dict(course="{R}.course_id", target="NULL"),
    "content_revisions": dict(course="{R}.course_id", target="NULL", omit={"body"}),
    "content_revision_attachments": dict(
        course="(SELECT course_id FROM content_revisions WHERE id = {R}.revision_id)", target="NULL"),
    "media_assets": dict(course="{R}.course_id", target="NULL"),
    "quizzes": dict(course="{R}.course_id", target="NULL"),
    "quiz_questions": dict(course="(SELECT course_id FROM quizzes WHERE id = {R}.quiz_id)", target="NULL"),
    "quiz_options": dict(
        course="(SELECT q.course_id FROM quiz_questions qq JOIN quizzes q ON q.id = qq.quiz_id WHERE qq.id = {R}.question_id)",
        target="NULL"),
    "enrollments": dict(course="{R}.course_id", target="{R}.user_id",
                        ignore={"last_node_id", "last_accessed_at"}),
    "coupons": dict(course="{R}.course_id", target="NULL", ignore={"active_redemptions"}),
    "coupon_redemptions": dict(course=ORDER_COURSE, target="{R}.user_id"),
    "orders": dict(course="{R}.course_id", target="{R}.user_id"),
    "payments": dict(course=ORDER_COURSE, target=ORDER_USER, ignore={"last_checked_at"}),
    "refunds": dict(course=ORDER_COURSE, target=ORDER_USER),
    "course_revenue_shares": dict(course="{R}.course_id", target="{R}.teacher_id"),
    "teacher_earnings": dict(course="{R}.course_id", target="{R}.teacher_id"),
    "teacher_payouts": dict(course="NULL", target="{R}.teacher_id"),
    "ad_spend": dict(course="NULL", target="NULL"),
    "course_reviews": dict(course="{R}.course_id", target="{R}.user_id"),
    "node_restore_requests": dict(course="{R}.course_id", target="{R}.requested_by_id"),
    # Content JSON is large and kept whole in site_page_versions: record that it changed, not the value.
    "site_pages": dict(course="NULL", target="NULL", row_id="{R}.page", omit={"content", "draft"},
                       ignore={"draft_saved_at"}),
    "site_page_versions": dict(course="NULL", target="NULL", omit={"content"}),
}


def parse_schema(text: str) -> dict[str, list[str]]:
    enums = set(re.findall(r"^enum\s+(\w+)\s*\{", text, re.M))
    tables: dict[str, list[str]] = {}
    for m in re.finditer(r"^model\s+(\w+)\s*\{(.*?)^\}", text, re.M | re.S):
        model, body = m.group(1), m.group(2)
        table_m = re.search(r'@@map\("([^"]+)"\)', body)
        table = table_m.group(1) if table_m else model
        cols: list[str] = []
        for line in body.splitlines():
            line = line.strip()
            if not line or line.startswith(("//", "@@")):
                continue
            parts = line.split()
            if len(parts) < 2:
                continue
            name, ftype = parts[0], parts[1].rstrip("?").rstrip("[]")
            if parts[1].endswith("[]"):
                continue  # relation list
            if ftype not in SCALARS and ftype not in enums:
                continue  # relation field
            col_m = re.search(r'@map\("([^"]+)"\)', line)
            cols.append(col_m.group(1) if col_m else name)
        tables[table] = cols
    return tables


def q(s: str) -> str:
    return "'" + s.replace("'", "''") + "'"


def value_expr(col: str, cfg: dict, r: str) -> str:
    if col in cfg.get("redact", set()):
        return f"IF({r}.{col} IS NULL, NULL, '[REDACTED]')"
    if col in cfg.get("omit", set()):
        return f"IF({r}.{col} IS NULL, NULL, '[OMITTED]')"
    return f"{r}.{col}"


def insert_stmt(table: str, cfg: dict, r: str, op: str, cols: str, old: str, new: str) -> str:
    course = cfg["course"].replace("{R}", r)
    target = cfg["target"].replace("{R}", r)
    row_id = cfg.get("row_id", "{R}.id").replace("{R}", r)
    return f"""  INSERT INTO audit_logs (occurred_at, table_name, row_id, operation, app_action, course_id, target_user_id,
                          changed_columns, old_values, new_values, actor_type, actor_user_id, actor_role,
                          request_id, ip, user_agent, reason, source, db_user, connection_id)
  VALUES (UTC_TIMESTAMP(3), {q(table)}, {row_id}, {op}, LEFT(@app_action, 64), {course}, {target},
          {cols}, {old}, {new},
          CASE WHEN @app_actor_id IS NOT NULL THEN 'USER' WHEN @app_source IS NOT NULL THEN 'SYSTEM' ELSE 'DB_DIRECT' END,
          LEFT(@app_actor_id, 36), LEFT(@app_actor_role, 32), LEFT(@app_request_id, 64), LEFT(@app_ip, 45),
          LEFT(@app_user_agent, 500), LEFT(@app_reason, 500), LEFT(@app_source, 64), USER(), CONNECTION_ID());"""


def full_row(table: str, cols: list[str], cfg: dict, r: str) -> str:
    pairs = ",\n                     ".join(f"{q(c)}, {value_expr(c, cfg, r)}" for c in cols)
    return f"JSON_OBJECT({pairs})"


def gen_table(table: str, all_cols: list[str], cfg: dict) -> str:
    ignore = ALWAYS_IGNORE | cfg.get("ignore", set()) | {c for c in all_cols if c.endswith("_guard")}
    cols = [c for c in all_cols if c not in ignore]
    out = [f"-- ----- {table} " + "-" * max(0, 70 - len(table))]

    # INSERT
    out.append(f"DROP TRIGGER IF EXISTS trg_audit_{table}_ai;")
    out.append(f"CREATE TRIGGER trg_audit_{table}_ai AFTER INSERT ON {table} FOR EACH ROW\nBEGIN")
    out.append(insert_stmt(table, cfg, "NEW", "'INSERT'", "NULL", "NULL", full_row(table, cols, cfg, "NEW")))
    out.append("END;\n")

    # UPDATE: only columns that changed
    out.append(f"DROP TRIGGER IF EXISTS trg_audit_{table}_au;")
    out.append(f"CREATE TRIGGER trg_audit_{table}_au AFTER UPDATE ON {table} FOR EACH ROW\nBEGIN")
    out.append("  DECLARE v_old JSON DEFAULT JSON_OBJECT();")
    out.append("  DECLARE v_new JSON DEFAULT JSON_OBJECT();")
    out.append("  DECLARE v_cols JSON DEFAULT JSON_ARRAY();")
    for c in cols:
        out.append(f"  IF NOT (OLD.{c} <=> NEW.{c}) THEN")
        out.append(f"    SET v_cols = JSON_ARRAY_APPEND(v_cols, '$', {q(c)}),")
        out.append(f"        v_old = JSON_SET(v_old, '$.{c}', {value_expr(c, cfg, 'OLD')}),")
        out.append(f"        v_new = JSON_SET(v_new, '$.{c}', {value_expr(c, cfg, 'NEW')});")
        out.append("  END IF;")
    if "deleted_at" in cols:
        op = ("CASE WHEN OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN 'SOFT_DELETE'"
              " WHEN OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN 'RESTORE' ELSE 'UPDATE' END")
    else:
        op = "'UPDATE'"
    out.append("  IF JSON_LENGTH(v_cols) > 0 THEN")
    out.append(insert_stmt(table, cfg, "NEW", op, "v_cols", "v_old", "v_new").replace("\n", "\n  ").replace("  INSERT", "    INSERT", 1))
    out.append("  END IF;")
    out.append("END;\n")

    # DELETE
    out.append(f"DROP TRIGGER IF EXISTS trg_audit_{table}_ad;")
    out.append(f"CREATE TRIGGER trg_audit_{table}_ad AFTER DELETE ON {table} FOR EACH ROW\nBEGIN")
    out.append(insert_stmt(table, cfg, "OLD", "'DELETE'", "NULL", full_row(table, cols, cfg, "OLD"), "NULL"))
    out.append("END;\n")
    return "\n".join(out)


def main() -> int:
    tables = parse_schema(SCHEMA.read_text(encoding="utf-8"))
    missing = [t for t in AUDITED if t not in tables]
    if missing:
        print(f"unknown tables in AUDITED: {missing}", file=sys.stderr)
        return 1
    print("-- =============================================================================")
    print("-- 002_audit_triggers.sql — GENERATED by tools/gen_audit_triggers.py. Do not edit.")
    print("-- Row-level audit (INSERT / UPDATE / DELETE) for every critical table.")
    print("--")
    print("-- The app identifies itself per transaction with session variables:")
    print("--   @app_actor_id, @app_actor_role, @app_request_id, @app_ip, @app_user_agent,")
    print("--   @app_reason, @app_action, @app_source")
    print("-- With no @app_actor_id and no @app_source the row is marked DB_DIRECT, which")
    print("-- is how manual edits made in a SQL console show up.")
    print("-- Note: MySQL does not fire triggers for cascaded FK actions, which is why")
    print("-- every relation in schema.prisma is ON DELETE/UPDATE RESTRICT.")
    print("-- =============================================================================\n")
    for table, cfg in AUDITED.items():
        print(gen_table(table, tables[table], cfg))
    print(f"-- {len(AUDITED)} tables, {3 * len(AUDITED)} triggers")
    return 0


if __name__ == "__main__":
    sys.exit(main())
