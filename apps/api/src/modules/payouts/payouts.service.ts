import { Injectable } from '@nestjs/common';
import { Prisma, withAudit } from '@shikhi/db';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { money } from '../courses/courses.service';

type Method = 'BANK_TRANSFER' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CASH' | 'OTHER';
const num = (v: unknown) => Number(v ?? 0).toFixed(2);

/**
 * course_revenue_shares, teacher_earnings, teacher_payouts; reads transaction_logs (A-08, decision #2).
 * Earnings are written by DB triggers at payment / refund time; the API records rates, payouts and adjustments.
 */
@Injectable()
export class PayoutsService {
  constructor(private readonly prisma: PrismaService) {}

  async shares(courseId?: string) {
    const rows = await this.prisma.db.courseRevenueShare.findMany({ where: { courseId }, orderBy: [{ courseId: 'asc' }, { teacherId: 'asc' }, { effectiveFrom: 'desc' }], include: { teacher: { select: { fullName: true } }, course: { select: { title: true } } } });
    return rows.map((r) => ({ id: r.id, courseId: r.courseId, courseTitle: r.course.title, teacherId: r.teacherId, teacherName: r.teacher.fullName, sharePercent: r.sharePercent.toFixed(2), effectiveFrom: r.effectiveFrom, effectiveTo: r.effectiveTo, note: r.note, current: !r.effectiveTo || r.effectiveTo > new Date() }));
  }

  /** New rate: the open row is closed at `effectiveFrom`, then the new one starts (sales use the rate at payment time). */
  async setShare(ctx: RequestCtx, d: { courseId: string; teacherId: string; sharePercent: number; effectiveFrom?: Date; note?: string }) {
    const from = d.effectiveFrom ?? new Date();
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.courseRevenueShare.updateMany({ where: { courseId: d.courseId, teacherId: d.teacherId, effectiveTo: null, effectiveFrom: { lt: from } }, data: { effectiveTo: from } });
        // DB: REVENUE_SHARE_OVERLAP, REVENUE_SHARE_OVER_100, REVENUE_SHARE_NOT_A_TEACHER (course row lock)
        await tx.courseRevenueShare.create({ data: { courseId: d.courseId, teacherId: d.teacherId, sharePercent: d.sharePercent, effectiveFrom: from, note: d.note, setById: ctx.userId! } });
      },
      { action: 'REVENUE_SHARE_SET', reason: d.note },
    );
    return this.shares(d.courseId);
  }

  async balances() {
    const rows = await this.prisma.db.$queryRaw<{ teacher_id: string; full_name: string; earned: unknown; paid_out: unknown; balance: unknown }[]>`SELECT * FROM v_teacher_balances ORDER BY balance DESC`;
    return rows.map((r) => ({ teacherId: r.teacher_id, fullName: r.full_name, earned: num(r.earned), paidOut: num(r.paid_out), balance: num(r.balance) }));
  }

  async teacher(teacherId: string) {
    const [bal, earnings, payouts, shares] = await Promise.all([
      this.balances().then((b) => b.find((x) => x.teacherId === teacherId) ?? { teacherId, earned: '0.00', paidOut: '0.00', balance: '0.00' }),
      this.prisma.db.teacherEarning.findMany({ where: { teacherId }, orderBy: { createdAt: 'desc' }, take: 200, include: { course: { select: { title: true } } } }),
      this.prisma.db.teacherPayout.findMany({ where: { teacherId }, orderBy: { paidAt: 'desc' } }),
      this.prisma.db.courseRevenueShare.findMany({ where: { teacherId }, orderBy: { effectiveFrom: 'desc' }, include: { course: { select: { title: true } } } }),
    ]);
    return {
      ...bal,
      shares: shares.map((s) => ({ courseId: s.courseId, courseTitle: s.course.title, sharePercent: s.sharePercent.toFixed(2), effectiveFrom: s.effectiveFrom, effectiveTo: s.effectiveTo })),
      earnings: earnings.map((e) => ({ id: e.id, courseId: e.courseId, courseTitle: e.course.title, orderId: e.orderId, refundId: e.refundId, entryType: e.entryType, baseAmount: money(e.baseAmount), sharePercent: e.sharePercent?.toFixed(2) ?? null, amount: money(e.amount), note: e.note, createdAt: e.createdAt })),
      payouts: payouts.map((p) => this.payoutView(p)),
    };
  }

  async recordPayout(ctx: RequestCtx, d: { teacherId: string; amount: number; method: Method; reference?: string; paidAt?: Date; note?: string }) {
    // DB: PAYOUT_EXCEEDS_BALANCE (locking read), PAYOUT_FORBIDDEN (platform admins only); ledger TEACHER_PAYOUT.
    const p = await withAudit(this.prisma.db, ctx, (tx) => tx.teacherPayout.create({ data: { teacherId: d.teacherId, amount: d.amount, method: d.method, reference: d.reference, paidAt: d.paidAt ?? new Date(), note: d.note, recordedById: ctx.userId! } }), { action: 'PAYOUT_RECORDED' });
    return this.payoutView(p);
  }

  async cancelPayout(ctx: RequestCtx, id: string, reason: string) {
    const p = await this.prisma.db.teacherPayout.findUnique({ where: { id } });
    if (!p) throw new AppError('NOT_FOUND');
    const done = p.status === 'CANCELLED' ? p : await withAudit(this.prisma.db, ctx, (tx) => tx.teacherPayout.update({ where: { id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledById: ctx.userId, cancelReason: reason } }), { action: 'PAYOUT_CANCELLED', reason });
    return this.payoutView(done);
  }

  /** Correction to a teacher's earnings (+ or −); only platform admins (DB: EARNING_ADJUSTMENT_FORBIDDEN). */
  async adjust(ctx: RequestCtx, d: { teacherId: string; courseId: string; amount: number; note: string }) {
    const e = await withAudit(
      this.prisma.db,
      ctx,
      (tx) => tx.teacherEarning.create({ data: { teacherId: d.teacherId, courseId: d.courseId, entryType: 'ADJUSTMENT', baseAmount: Math.abs(d.amount), amount: d.amount, note: d.note, createdById: ctx.userId } }),
      { action: 'EARNING_ADJUSTED', reason: d.note },
    );
    return { id: e.id, amount: money(e.amount), entryType: e.entryType };
  }

  /** W3-16: account balances (sum 0), reconciliation (columns must match), latest entries. */
  async ledger(page = 1, pageSize = 50) {
    const [balances, reconciliation, entries, total] = await Promise.all([
      this.prisma.db.$queryRaw<{ account: string; teacher_id: string | null; debits: unknown; credits: unknown; balance: unknown }[]>`SELECT * FROM v_ledger_balances ORDER BY account`,
      this.reconciliation(),
      this.prisma.db.transactionLog.findMany({ orderBy: { id: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.db.transactionLog.count(),
    ]);
    return {
      balances: balances.map((b) => ({ account: b.account, teacherId: b.teacher_id, debits: num(b.debits), credits: num(b.credits), balance: num(b.balance) })),
      reconciliation,
      entries: { items: entries.map((l) => ({ id: String(l.id), txnRef: l.txnRef, txnType: l.txnType, debit: l.debitAccount, credit: l.creditAccount, amount: money(l.amount), orderId: l.orderId, teacherId: l.teacherId, occurredAt: l.occurredAt })), page, pageSize, total },
    };
  }

  async reconciliation() {
    const rows = await this.prisma.db.$queryRaw<{ check_name: string; operational: unknown; ledger: unknown }[]>`SELECT * FROM v_ledger_reconciliation`;
    return rows.map((r) => ({ check: r.check_name, operational: num(r.operational), ledger: num(r.ledger), ok: new Prisma.Decimal(num(r.operational)).eq(num(r.ledger)) }));
  }

  /** W2-19: a teacher's own shares, earnings and payouts. */
  myEarnings(ctx: RequestCtx) {
    return this.teacher(ctx.userId!);
  }

  private payoutView(p: Prisma.TeacherPayoutGetPayload<object>) {
    return { id: p.id, teacherId: p.teacherId, amount: money(p.amount), method: p.method, reference: p.reference, status: p.status, paidAt: p.paidAt, note: p.note, cancelledAt: p.cancelledAt, cancelReason: p.cancelReason };
  }
}
