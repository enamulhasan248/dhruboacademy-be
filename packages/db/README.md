# EdTech Platform — Database Design (Phase 1)

MySQL 8.4 LTS (8.0.16+ works) · InnoDB · utf8mb4 · Prisma 7 · NestJS

41 tables · 93 CHECK constraints · 91 rule triggers + 63 audit triggers · 12 procedures · 5 functions · 11 views · 101 edge-case tests

> Supersedes the PostgreSQL design of 26 Oct 2026. Spec v1.1 fixed the database as MySQL 8, so the
> model was rebuilt around MySQL's limits (no partial indexes, no exclusion
> constraints, no deferred checks, no sequences, triggers not fired by FK cascades).

> **Status:** written and statically checked (schema relation checker, SQL block/DECLARE lint,
> JS syntax), but **not yet executed against a live MySQL**. Run `./tools/test-db.sh` before the
> first migration and fix whatever it reports.

## Files

| File | What it is |
|---|---|
| `prisma/schema.prisma` | Every table, column, enum, relation and index. Source of truth for the Prisma client. |
| `prisma/sql/001_rules.sql` | CHECK constraints, business-rule triggers, procedures, read helpers, views, settings seed. |
| `prisma/sql/002_audit_triggers.sql` | Row-level audit triggers (INSERT / UPDATE / DELETE) on 21 critical tables. **Generated.** |
| `prisma.config.ts` | Prisma 7 config (connection URL lives here). |
| `src/db/with-audit.ts` | NestJS helper: runs a write in a transaction that tells MySQL who is acting; maps DB error codes to HTTP. |
| `test/edge-cases.test.mjs` | 100 transactional tests + a two-connection coupon race. |
| `tools/test-db.sh` | One command: MySQL in Docker → schema from Prisma → both SQL files → tests. |
| `tools/gen_audit_triggers.py` | Regenerates 002 from the Prisma schema. |
| `tools/check_schema.py` | Offline relation / index checks (complements `prisma validate`). |
| `tools/grants.sql` | App, migrator and read-only DB users. |
| `docker-compose.yml` | MySQL 8.4 with the server settings the schema needs. |

## Setup

```bash
pnpm add -D prisma mysql2 && pnpm add @prisma/client @prisma/adapter-mariadb   # Prisma 7 uses the mariadb adapter for MySQL

# 1. Tables
npx prisma migrate dev --name init

# 2. Rules: empty migration, paste prisma/sql/001_rules.sql into it
npx prisma migrate dev --create-only --name rules
npx prisma migrate dev

# 3. Audit: empty migration, paste prisma/sql/002_audit_triggers.sql into it
npx prisma migrate dev --create-only --name audit_triggers
npx prisma migrate dev
```

Test everything (needs Docker):

```bash
./tools/test-db.sh
```

**Server settings the schema relies on** (RDS / Aurora: put them in the parameter group):

| Setting | Value | Why |
|---|---|---|
| `time_zone` | `+00:00` | `DATETIME` holds UTC; Prisma's `now()` default uses the session zone. |
| `log_bin_trust_function_creators` | `1` | Creating triggers / functions with binary logging on. |
| `binlog_format` | `ROW` (default) | Triggers call `RANDOM_BYTES()` for UUIDs. |
| character set | `utf8mb4` / `utf8mb4_unicode_ci` | Bangla text (X-10). Must equal the collation Prisma gives tables, or routine parameters clash with columns ("Illegal mix of collations"). |

**When the schema changes:** run `python3 tools/gen_audit_triggers.py > prisma/sql/002_audit_triggers.sql`
and ship the result as a new migration (it drops and recreates the triggers). `test-db.sh` fails if 002 is stale.
If a migration ever changes `sort_key` columns, re-run section 0 of 001 (binary collation).

## Conventions

| Topic | Choice | Why |
|---|---|---|
| IDs | UUIDv7 in `CHAR(36)`; logs and ledger use `BIGINT AUTO_INCREMENT` | Time-ordered, so InnoDB's clustered index stays append-only. Safe in URLs. Triggers make them with `fn_uuid7()`. |
| Money | `DECIMAL(12,2)`, BDT only (CHECK) | Exact; matches SSLCommerz amounts. |
| Time | `DATETIME(3)` in UTC | Display in Asia/Dhaka. Order numbers use the Dhaka year. |
| Naming | snake_case in DB, camelCase in TS via `@map` | Readable SQL, idiomatic TS. |
| Relations | All `ON DELETE RESTRICT ON UPDATE RESTRICT` | MySQL does **not** fire triggers on cascaded rows, so a cascade would skip the audit log. |
| Partial unique indexes | `*_guard` columns: 1 while the rule applies, NULL otherwise, inside a UNIQUE key; set by BEFORE triggers | MySQL has no `WHERE` on indexes; NULLs never collide. |
| Soft delete | `deleted_at` (+ `deleted_by_id`, `delete_batch_id` on nodes) | T-07: admin restores. |
| Never deleted | users, courses, nodes, orders, payments, refunds, enrollments, redemptions, earnings, payouts, ledger, audit | Triggers block `DELETE`. |
| Actor columns | `*_by_id` are plain `CHAR(36)`, no FK | Users are never hard-deleted; avoids ~30 back-relations. |
| Log tables | No FKs, append-only | Logs never block or get blocked by the rows they describe. |
| Errors | `SIGNAL SQLSTATE '45000'` with `MESSAGE_TEXT = 'CODE: detail'` | `mapDbError()` turns `CODE` into an HTTP status in one place. |

## Entity map

```mermaid
erDiagram
  users ||--o{ auth_sessions : has
  users ||--o{ verification_tokens : has
  users ||--o{ attribution_touches : "linked at signup"
  users ||--o{ courses : "course admin"
  courses ||--o{ course_teachers : has
  users ||--o{ course_teachers : teaches
  courses ||--o{ content_nodes : contains
  content_nodes ||--o{ content_nodes : "parent of"
  content_nodes ||--o{ content_revisions : versions
  content_revisions ||--o{ content_revision_attachments : files
  content_revisions }o--o| media_assets : uses
  content_nodes ||--o| quizzes : "QUIZ node"
  quizzes ||--o{ quiz_questions : has
  quiz_questions ||--o{ quiz_options : has
  quizzes ||--o{ quiz_attempts : has
  quiz_attempts ||--o{ quiz_attempt_answers : has
  users ||--o{ enrollments : has
  courses ||--o{ enrollments : has
  users ||--o{ lesson_progress : has
  content_nodes ||--o{ lesson_progress : tracks
  users ||--o{ orders : places
  courses ||--o{ orders : "sold in"
  orders ||--o{ payments : attempts
  orders ||--o{ refunds : has
  orders ||--o| coupon_redemptions : uses
  coupons ||--o{ coupon_redemptions : has
  orders ||--o{ enrollments : grants
  courses ||--o{ course_revenue_shares : "rate history"
  orders ||--o{ teacher_earnings : credits
  users ||--o{ teacher_payouts : receives
  attribution_touches ||--o{ orders : "attributed to"
```

`transaction_logs`, `audit_logs` and the other logs reference rows by id without FKs.

## Tables by domain

**Identity & auth:** `users` (one table, roles `STUDENT` / `TEACHER` / `PLATFORM_ADMIN`), `auth_sessions` (one row per refresh token, rotation family), `verification_tokens` (hashes only; email now, SMS later).

**Attribution:** `attribution_touches` (UTM, click ids, referrer, landing page per anonymous visitor; `users.first_touch_id` / `signup_touch_id` satisfy X-06).

**Settings:** `platform_settings` (refund window, order TTL, gateway min/max …, read by triggers).

**Courses:** `courses` (one `course_admin_id`, so "exactly one course admin" is structural), `course_slug_redirects`, `course_teachers`.

**Content:** `content_nodes` (whole outline in one tree), `content_revisions` (draft / live / history of each lesson), `content_revision_attachments` ("other files"), `media_assets` (S3 files and Bunny / Cloudflare Stream videos).

**Quizzes:** `quizzes`, `quiz_questions`, `quiz_options`, `quiz_attempts` (frozen question snapshot), `quiz_attempt_answers`.

**Learning:** `enrollments` (one row per student per course, ever), `lesson_progress`.

**Commerce:** `coupons`, `coupon_redemptions`, `order_number_counters`, `orders`, `payments` (one row per SSLCommerz attempt), `refunds`.

**Teacher money:** `course_revenue_shares`, `teacher_earnings`, `teacher_payouts`.

**Transaction log:** `transaction_logs` (balanced financial journal, see below).

**Analytics:** `analytics_events`, `search_logs`, `ad_spend`, `analytics_daily_source`, `analytics_daily_course`.

**Messaging:** `notification_logs`, `notification_suppressions`, `outbox_events`.

**Logs:** `audit_logs`, `auth_events`, `payment_gateway_events`, `media_access_logs`.

### Content model

- **One tree, typed nodes.** `CHAPTER` at the root, `SECTION` under a chapter, `SUBSECTION` under a section, `LESSON` / `QUIZ` under any of the three. Levels only go down, so a cycle is impossible and depth is at most 3.
- **Fractional sort keys** (`fractional-indexing` npm). A drag-and-drop updates one row. The column is `ascii_bin` so `a0` and `A0` differ; uniqueness among live siblings via `sibling_scope` + `alive_guard`.
- **Draft vs live.** At most one `DRAFT` and one `PUBLISHED` revision per lesson. Published and superseded revisions are immutable. `CALL sp_publish_lesson(node, actor)` swaps them atomically and copies the title to the node.
- **Delete / restore.** `CALL sp_soft_delete_node(node, actor)` marks the subtree with one batch id. `CALL sp_restore_node(node, actor)` brings back exactly that batch, so lessons deleted earlier on their own stay deleted.

### Payment flow

1. **Checkout.** Insert `orders` with the price the page showed and the typed coupon code. The trigger checks the course, the student and the coupon, recomputes the discount and assigns `ORD-2026-000123`. It also reserves the coupon use under a row lock. A 0-BDT total is paid at once.
2. **Start payment.** Insert `payments` (`INITIATED`, fresh `tran_id`). The amount must equal the order total and the order must be pending and unexpired. Log the init call in `payment_gateway_events`.
3. **Gateway reply.** Store each redirect / IPN raw in `payment_gateway_events` first (`dedupe_key` stops repeats), then call the validation API.
4. **Confirmed.** `UPDATE payments SET status='VALIDATED', val_id, validated_amount …`. Triggers then:
   - mark the order `PAID`;
   - redeem the coupon;
   - create or reactivate the enrollment (X-02);
   - credit each teacher's share;
   - post the transaction log;
   - queue the receipt in `outbox_events`.

   All of this happens in the payer's transaction, so none of it can be forgotten.
5. **Jobs.** `v_orders_to_expire` (expiry releases the coupon), `v_stale_pending_payments` (reconcile with the transaction-query API), `v_payments_needing_review`.

## Transaction log (`transaction_logs`)

An append-only, double-entry journal. Each row moves `amount` from `credit_account` to `debit_account`, so every row balances by construction and an account balance is a plain sum. Only triggers write it; `txn_ref` makes each posting idempotent.

| Event | Txn type | Debit | Credit |
|---|---|---|---|
| Payment validated | `PAYMENT_CAPTURED` | GATEWAY_RECEIVABLE | SALES_REVENUE |
| SSLCommerz fee (`amount − store_amount`) | `GATEWAY_FEE` | GATEWAY_FEE_EXPENSE | GATEWAY_RECEIVABLE |
| Paid twice / refused after review | `UNAPPLIED_PAYMENT_CAPTURED` | GATEWAY_RECEIVABLE | CUSTOMER_CREDIT |
| Refund of a sale | `REFUND_ISSUED` | SALES_REVENUE | GATEWAY_RECEIVABLE or CASH |
| Refund of unapplied money | `UNAPPLIED_PAYMENT_REFUNDED` | CUSTOMER_CREDIT | GATEWAY_RECEIVABLE or CASH |
| Teacher share of a sale | `TEACHER_EARNING` | TEACHER_SHARE_EXPENSE | TEACHER_PAYABLE (teacher) |
| Share reversed by a refund | `TEACHER_EARNING_REVERSAL` | TEACHER_PAYABLE | TEACHER_SHARE_EXPENSE |
| Admin adjustment | `TEACHER_ADJUSTMENT` | either way | |
| Manual payout | `TEACHER_PAYOUT` | TEACHER_PAYABLE | CASH |
| Payout cancelled | `TEACHER_PAYOUT_CANCELLED` | CASH | TEACHER_PAYABLE |

`v_ledger_balances` gives every account's balance (the grand total is always 0). `v_ledger_reconciliation` compares the journal with `payments`, `refunds` and teacher balances, and should always show equal columns.

## Audit log (`audit_logs`)

Every `INSERT`, `UPDATE` and `DELETE` on 21 critical tables is recorded **by the database**, so the API, background jobs, migrations and a human in a SQL console are all covered.

- **Audited tables:** users, platform_settings, courses, course_teachers, content_nodes, content_revisions, content_revision_attachments, media_assets, quizzes, quiz_questions, quiz_options, enrollments, coupons, coupon_redemptions, orders, payments, refunds, course_revenue_shares, teacher_earnings, teacher_payouts, ad_spend.
- **Row content:**
  - `operation` is `INSERT`, `UPDATE`, `DELETE`, `SOFT_DELETE` or `RESTORE`.
  - Updates store only the changed columns, as `changed_columns`, `old_values` and `new_values`.
  - `course_id` lets the course admin read the course's full history (CA-04), and `target_user_id` gives per-user history.
- **Who did it:** `withAudit()` sets these session variables at the start of each transaction:
  - `@app_actor_id`, `@app_actor_role`, `@app_request_id`
  - `@app_ip`, `@app_user_agent`
  - `@app_action` (a business verb such as `COURSE_PUBLISHED`)
  - `@app_reason`
  - `@app_source` (`api`, `job:order-expiry`, …)

  With none set, the row is marked `DB_DIRECT` and carries `USER()` and `CONNECTION_ID()`. That is how manual console edits show up.
- **Secrets:** `password_hash` is written as `[REDACTED]`. Lesson bodies are `[OMITTED]`, because published revisions are already kept as history. Noise columns are ignored: `updated_at`, `lock_version`, guards, login counters, resume pointers and the coupon counter. An update that only touches those writes no audit row.
- **Tamper-proof:** `UPDATE` and `DELETE` on `audit_logs`, `transaction_logs` and `payment_gateway_events` always fail. `auth_events`, `media_access_logs` and `analytics_events` can only be purged by the retention job (`SET @app_allow_log_purge = 1`). The app DB user has no `DROP`, so it can't `TRUNCATE` (which skips triggers). See `tools/grants.sql`.

Specialised logs sit beside it: `auth_events` (logins, failures, lockouts, resets), `payment_gateway_events` (raw SSLCommerz traffic), `media_access_logs` (every signed URL, X-03) and `notification_logs`.

## Edge cases and where they are handled

Every row marked *test* has a case in `test/edge-cases.test.mjs`; *(app)* means NestJS owns it.

### Accounts

| Case | Handled by |
|---|---|
| Same email in different case / spaces | `email_normalized` unique, set by trigger, CHECK *test* |
| Same phone typed by two people | `verified_phone` unique only once verified *test* |
| Email changed → old verification kept | Trigger clears `email_verified_at` *test* |
| Suspended user keeps a refresh token | Trigger revokes all sessions; new sessions refused (A-02) *test* |
| Password reset leaves sessions / other reset links alive | Trigger revokes both *test* |
| "Resend code" leaves two live tokens | One live token per user + purpose *test* |
| OTP / link brute force | `attempts ≤ max_attempts`; `TOKEN_LOCKED` *test* |
| Last super admin demoted or suspended | `LAST_PLATFORM_ADMIN` *test* |
| Teacher with courses demoted to student | `USER_HAS_TEACHING_ASSIGNMENTS` *test* |
| Temporary password never expires (T-01) | CHECK *test* |
| Stolen refresh token replayed | `family_id`; reuse revokes the family *(app)* |

### Courses and content

| Case | Handled by |
|---|---|
| Course with zero or two admins | `courses.course_admin_id` NOT NULL; admin auto-added as teacher *test* |
| Admin reassignment (A-03) | One `UPDATE`; old admin stays a teacher; current admin can't be removed *test* |
| Student added as teacher / admin | `TEACHER_ROLE_REQUIRED`, `INVALID_COURSE_ADMIN` *test* |
| Publishing an empty course | `COURSE_HAS_NO_PUBLISHED_LESSONS` *test* |
| Price 1–9 BDT (SSLCommerz minimum is 10) | `PRICE_BELOW_GATEWAY_MIN` *test* |
| Slug renamed while ads point at the old URL | Redirect row; reuse by another course blocked; reclaim works *test* |
| Deleting a course paid students use | `COURSE_HAS_ACTIVE_ENROLLMENTS` (unpublish instead) *test* |
| Section under section, lesson under lesson, node from another course | Tree trigger *test* |
| Two siblings with the same position; `a0` vs `A0` | Unique among live siblings, binary collation *test* |
| Delete a chapter, then restore it | One batch per delete; restore exact batch; `NOT_BATCH_ROOT` *test* |
| Restoring a lesson whose chapter is still deleted | `PARENT_DELETED` *test* |
| Restored node collides with a new sibling | `SORT_KEY_CONFLICT` *test* |
| Editing / adding under a deleted node | `NODE_DELETED`, `PARENT_DELETED` *test* |
| Hard delete of nodes, courses | Forbidden *test* |
| Video lesson published before transcoding | `MEDIA_NOT_READY` *test* |
| Wrong file type / file from another course | `MEDIA_KIND_MISMATCH`, `MEDIA_FROM_OTHER_COURSE` *test* |
| Students see a half-written edit | Separate draft; live revision immutable *test* |
| Video or PDF made public | CHECK: only images can be `PUBLIC` *test* |
| Deleting a file a live lesson uses | `MEDIA_IN_USE` *test* |
| Quiz with 0 or 2 correct answers on single choice | `QUIZ_INVALID` at publish *test* |
| Unpublished section still visible | `v_node_visibility` checks every ancestor *test* |
| Two teachers edit the same draft | `lock_version` optimistic locking *(app)* |

### Quizzes and progress

| Case | Handled by |
|---|---|
| Teacher edits questions after students answered | Snapshot on each attempt; questions soft-deleted only *test* |
| Double-click "Start quiz" | One `IN_PROGRESS` attempt per student per quiz *test* |
| Changing a submitted score / answer | `ATTEMPT_FINAL` *test* |
| Attempts past the limit | `QUIZ_ATTEMPTS_EXHAUSTED` (abandoned ones don't count) *test* |
| Teacher preview skews analytics | `is_teacher_preview`, allowed without enrollment *test* |
| Progress without enrollment / on a chapter / wrong course | `NOT_ENROLLED`, `PROGRESS_NODE_NOT_LESSON`, composite FK *test* |
| Out-of-order progress beacons | Time spent never decreases *test* |
| Lessons added or removed after finishing | `fn_course_progress()` counts visible lessons; completion stamped at 100 % *test* |

### Orders and coupons

| Case | Handled by |
|---|---|
| Buying a draft / unpublished / deleted course | `COURSE_NOT_PURCHASABLE` *test* |
| Buying before verifying email | `EMAIL_NOT_VERIFIED` *test* |
| Price changed while the page was open; fake total | `PRICE_MISMATCH`, `TOTAL_MISMATCH` *test* |
| Double-click "Buy" | One `PENDING` order per student per course *test* |
| Course already owned / teacher buys own course | `ALREADY_ENROLLED`, `OWN_COURSE` *test* |
| Coupon unknown / other course / expired / paused / below minimum | Named errors *test* |
| Two students race for the last coupon use | Row lock on the counter; loser gets `COUPON_EXHAUSTED` (two connections) *test* |
| Same student reuses a coupon | `per_user_limit` with a locking read *test* |
| Abandoned checkout holds a coupon use | Expiry releases it *test* |
| Coupon leaves 1–9 BDT to pay | `ORDER_TOTAL_BELOW_GATEWAY_MIN` *test* |
| 100 % coupon / free course | Order paid at once, no payment row *test* |
| Editing a coupon after it was used | `COUPON_IN_USE`; limit not below usage *test* |
| Teacher creates a platform coupon / another course's coupon | `COUPON_FORBIDDEN` *test* |
| Order totals edited after checkout | `ORDER_IMMUTABLE` *test* |
| Order marked paid by hand | `ORDER_NOT_PAID` *test* |

### Payments

| Case | Handled by |
|---|---|
| Payment amount ≠ order total; validated amount differs | `PAYMENT_AMOUNT_MISMATCH` *test* |
| Payment on an expired order | `ORDER_EXPIRED` *test* |
| Access before server confirmation (X-02) | `PURCHASE_NOT_PAID` *test* |
| Same IPN twice | `dedupe_key` unique *test* |
| Paid twice in two tabs | Second becomes `DUPLICATE`, flagged for refund *test* |
| Money for an expired order | Still pays it; coupon re-redeemed past its limit *test* |
| Money for an expired order after buying again | `DUPLICATE` *test* |
| Gateway said FAILED, then VALID | Success wins *test* |
| SSLCommerz `risk_level = 1` | `ON_HOLD`; release / refuse needs a reviewer; refused money refundable *test* |
| Captured payment edited or deleted | `PAYMENT_FINAL`, `PAYMENT_DELETE_FORBIDDEN` *test* |
| Payment stuck pending | `v_stale_pending_payments` for the reconciliation job |
| Endless retries on one order | `max_payment_attempts` setting |

### Refunds and teacher money

| Case | Handled by |
|---|---|
| Refund > paid, counting open requests | `REFUND_EXCEEDS_PAID` under an order lock *test* |
| Partial refunds | `PARTIALLY_REFUNDED` → `REFUNDED`; proportional share reversal; last refund reverses the exact remainder *test* |
| Refund after 7 days | `REFUND_WINDOW_CLOSED` unless override + reason *test* |
| Refund completed without a reference | `REFUND_REF_REQUIRED` *test* |
| `refunded_amount` edited by hand | `REFUND_TOTAL_MISMATCH` *test* |
| Re-buying after a refund | Same enrollment row reactivated *test* |
| Refunding a duplicate | Order and access untouched *test* |
| Overlapping rates / shares > 100 % / non-teacher | Named errors (course row lock) *test* |
| Rate change | Close old row, add new; sales use the rate at payment time *test* |
| Earnings job retried / ledger edited | One SALE per order per teacher; immutable; corrections are ADJUSTMENT by an admin *test* |
| Payout larger than balance; payout cancelled | `PAYOUT_EXCEEDS_BALANCE`; reversing ledger entry *test* |

### Logs

| Case | Handled by |
|---|---|
| Ledger out of balance / out of sync | Balanced rows; `v_ledger_reconciliation` *test* |
| Someone edits or deletes logs | Append-only triggers; purge flag never unlocks money or audit *test* |
| Console edit without app context | `DB_DIRECT` *test* |
| Password hash in the audit log | `[REDACTED]` *test* |
| Receipt lost when Redis is down | `outbox_events` written in the payer's transaction |
| Receipt sent twice | `notification_logs.dedupe_key` |
| Account sharing on paid videos | `v_possible_account_sharing` |

## What the app still owns

- **Permissions (X-04).** RBAC guards and course-level roles. The DB backs the money and grant rules (coupon creator, manual grants, payouts, adjustments), and `fn_can_access_node(user, node)` is the check before every signed URL.
- **Transactions.** Wrap every write in `withAudit()`, including the extra steps of a refund with access revocation. The procedures (`sp_publish_lesson`, `sp_soft_delete_node`, `sp_restore_node`) are called inside it.
- **Optimistic locking.** `UPDATE … WHERE lock_version = n` on courses, nodes and drafts.
- **Grading.** Write the answers with their scores, then submit the attempt (submitted attempts are final).
- **Jobs (BullMQ):**
  - order expiry;
  - payment reconciliation;
  - outbox publisher;
  - abandoned upload cleanup;
  - daily rollups;
  - log retention;
  - `v_coupon_counter_drift` check.
- **Request data.** Map `utm_source` to a `MarketingChannel`, hash IPs for attribution, and clamp client timestamps and `engaged_ms`.

## Assumptions (spec decisions + defaults taken)

| Topic | Modelled | If it changes |
|---|---|---|
| Access duration | Lifetime (`enrollments.expires_at` stays NULL) | Set it; status logic already exists |
| Revenue share base | % of what the student paid (after coupon, before SSLCommerz fee) | `base_amount` is stored per row; change `sp_on_order_paid` |
| Refund | 7 days, admin processes, full refund revokes access by default (`revoke_access`) | `refund_window_days` setting |
| Unpublish vs delete | Unpublish hides from catalog and stops sales; enrolled students keep access. Delete blocked while students are active | Relax `trg_courses_bu` |
| Language | One per course (`courses.language`); UI locale on `users.preferred_locale` | Add `language` to revisions |
| Video host | Bunny or Cloudflare Stream; files on private S3 | Add an enum value |
| SMS | Not in phase 1; `channel` columns ready | Insert `SMS` rows |
| Email verification | Required before buying | Remove the check in `trg_orders_bi` |
| Free courses | Price 0 allowed (enroll via 0-BDT order or `FREE`) | CHECK `price > 0` |

## Operations

- **Scale.** Phase 1 (≤ 50 students, ≤ 5 courses) is tiny for this design. `analytics_events` and `media_access_logs` grow fastest. Past ~20M rows, partition them by month or move raw events to PostHog / ClickHouse.
- **Retention:**
  - Purge `auth_events` and `media_access_logs` after 12 months, and raw `analytics_events` after 13 months (rollups stay).
  - Keep `audit_logs`, `payment_gateway_events`, `transaction_logs` and every money table for at least 6 years. That is a common retention period for accounting records; confirm with your accountant.
- **Backups (X-09):** managed MySQL with point-in-time recovery (binlog), plus the daily dump. Test a restore monthly.
- **Personal data:** to erase a person, set `status = DEACTIVATED` and overwrite `email`, `phone` and `full_name` with placeholders. Orders and payments stay for accounting. The audit log keeps old values, so restrict who can read it.
- **DB users:** `tools/grants.sql`. The app user has `SELECT, INSERT, UPDATE, DELETE, EXECUTE` only.
