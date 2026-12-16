// NestJS / Prisma 7 helper: run every write inside one transaction that first
// tells MySQL who is acting. The audit triggers (002_audit_triggers.sql) and
// the ledger read these session variables.
//
//   await withAudit(this.prisma, ctx, (tx) =>
//     tx.course.update({ where: { id }, data: { price } }), { action: 'PRICE_CHANGED' });
//
// Rules
//  * All writes go through withAudit (or withSystem for jobs). A write outside
//    it is logged as DB_DIRECT, or worse, with a stale actor left on a pooled
//    connection, so add a lint rule against bare prisma.<model>.create/update.
//  * Every variable is set on entry, including NULLs, so a previous request's
//    values never leak into this one.
//  * Trigger errors arrive as MySQL 1644 with message "<CODE>: <detail>";
//    mapDbError() turns them into HTTP errors.
import type { PrismaClient, Prisma } from '../generated/prisma/client';

export interface AuditContext {
  userId: string | null;      // null for jobs
  role?: string | null;       // STUDENT | TEACHER | PLATFORM_ADMIN
  requestId: string;
  ip?: string | null;
  userAgent?: string | null;
  source: string;             // 'api' | 'job:order-expiry' | 'migration' …
}

export interface AuditOptions {
  action?: string;            // business verb, e.g. COURSE_PUBLISHED
  reason?: string;            // free text the admin typed (suspension, refund …)
  timeoutMs?: number;
}

export async function withAudit<T>(
  prisma: PrismaClient,
  ctx: AuditContext,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  opts: AuditOptions = {},
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET @app_actor_id = ${ctx.userId}, @app_actor_role = ${ctx.role ?? null},
        @app_request_id = ${ctx.requestId}, @app_ip = ${ctx.ip ?? null},
        @app_user_agent = ${ctx.userAgent ?? null}, @app_source = ${ctx.source},
        @app_action = ${opts.action ?? null}, @app_reason = ${opts.reason ?? null}`;
      try {
        return await fn(tx);
      } finally {
        await tx.$executeRaw`SET @app_actor_id = NULL, @app_actor_role = NULL, @app_request_id = NULL,
          @app_ip = NULL, @app_user_agent = NULL, @app_source = NULL, @app_action = NULL, @app_reason = NULL`;
      }
    },
    { timeout: opts.timeoutMs ?? 10_000, isolationLevel: 'RepeatableRead' },
  );
}

export const withSystem = <T>(prisma: PrismaClient, job: string, fn: (tx: Prisma.TransactionClient) => Promise<T>) =>
  withAudit(prisma, { userId: null, requestId: `${job}:${Date.now()}`, source: `job:${job}` }, fn);

// ---------------------------------------------------------------------------
// Error mapping: one place, one table.
// ---------------------------------------------------------------------------
const HTTP: Record<string, number> = {
  ALREADY_ENROLLED: 409, OWN_COURSE: 409, COUPON_EXHAUSTED: 409, COUPON_ALREADY_USED: 409,
  PRICE_MISMATCH: 409, TOTAL_MISMATCH: 409, SLUG_TAKEN: 409, SORT_KEY_CONFLICT: 409,
  COURSE_NOT_PURCHASABLE: 422, COUPON_NOT_FOUND: 404, COUPON_EXPIRED: 422, COUPON_INACTIVE: 422,
  COUPON_NOT_FOR_COURSE: 422, COUPON_MIN_ORDER: 422, EMAIL_NOT_VERIFIED: 403, USER_NOT_ACTIVE: 403,
  GRANT_FORBIDDEN: 403, COUPON_FORBIDDEN: 403, PAYOUT_FORBIDDEN: 403, QUIZ_ACCESS_DENIED: 403,
  REFUND_WINDOW_CLOSED: 422, REFUND_EXCEEDS_PAID: 422, PAYOUT_EXCEEDS_BALANCE: 422,
  MEDIA_NOT_READY: 422, MEDIA_IN_USE: 409, LAST_PLATFORM_ADMIN: 409, CANNOT_REMOVE_COURSE_ADMIN: 409,
  COURSE_HAS_ACTIVE_ENROLLMENTS: 409,
};

export function mapDbError(e: unknown): { status: number; code: string; message: string } | null {
  const err = e as { code?: string; meta?: { code?: string; message?: string }; message?: string };
  const msg = err?.meta?.message ?? err?.message ?? '';
  const m = /([A-Z][A-Z0-9_]{2,}): (.+)$/m.exec(msg);
  if (m) return { status: HTTP[m[1]] ?? 422, code: m[1], message: m[2] };
  if (/Duplicate entry/.test(msg)) return { status: 409, code: 'DUPLICATE', message: 'Already exists' };
  if (/Check constraint '([^']+)' is violated/.test(msg)) {
    return { status: 422, code: 'INVALID_DATA', message: RegExp.$1 };
  }
  return null;
}
