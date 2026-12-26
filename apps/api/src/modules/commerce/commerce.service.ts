import { Injectable } from '@nestjs/common';
import { Prisma, withAudit } from '@shikhi/db';
import { AppError } from '../../common/errors';
import { pageOf, skipTake, type PageQuery } from '../../common/pagination';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { money } from '../courses/courses.service';
import { MarketingService } from '../marketing/marketing.service';
import { SettingsService } from '../settings/settings.service';

type Dec = Prisma.Decimal;
const D = (v: number | string | Dec) => new Prisma.Decimal(v);

/** Same discount math as trg_orders_bi, so the checkout shows exactly what the DB will charge. */
export function discountFor(c: { discountType: 'PERCENT' | 'FIXED'; discountValue: Dec; maxDiscountAmount: Dec | null }, price: Dec): Dec {
  let d = c.discountType === 'PERCENT' ? price.mul(c.discountValue).div(100).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP) : c.discountValue;
  if (c.discountType === 'PERCENT' && c.maxDiscountAmount) d = Prisma.Decimal.min(d, c.maxDiscountAmount);
  return Prisma.Decimal.min(d, price);
}

/** orders, coupons (S-02, S-07, CA-03 use). The DB re-checks every rule at insert (Arch §7.1 step 2). */
@Injectable()
export class CommerceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
    private readonly analytics: AnalyticsService,
    private readonly marketing: MarketingService,
  ) {}

  private async purchasable(courseId: string) {
    const c = await this.prisma.db.course.findFirst({ where: { id: courseId, status: 'PUBLISHED', deletedAt: null } });
    if (!c) throw new AppError('COURSE_NOT_PURCHASABLE');
    return c;
  }

  /** Pre-check with the DB's error codes (friendly errors); the order insert is the final word. */
  async quote(userId: string, courseId: string, code?: string) {
    const course = await this.purchasable(courseId);
    let discount = D(0);
    let couponCode: string | null = null;
    if (code) {
      const norm = code.trim().toUpperCase();
      const c = await this.prisma.db.coupon.findFirst({ where: { codeNormalized: norm, deletedAt: null } });
      const now = new Date();
      if (!c) throw new AppError('COUPON_NOT_FOUND');
      if (!c.isActive) throw new AppError('COUPON_INACTIVE');
      if (c.startsAt && now < c.startsAt) throw new AppError('COUPON_NOT_STARTED');
      if (c.endsAt && now >= c.endsAt) throw new AppError('COUPON_EXPIRED');
      if (c.courseId && c.courseId !== courseId) throw new AppError('COUPON_NOT_FOR_COURSE');
      if (c.minOrderAmount && course.price.lt(c.minOrderAmount)) throw new AppError('COUPON_MIN_ORDER');
      if (c.maxRedemptions != null && c.activeRedemptions >= c.maxRedemptions) throw new AppError('COUPON_EXHAUSTED');
      const mine = await this.prisma.db.couponRedemption.count({ where: { couponId: c.id, userId, status: { in: ['RESERVED', 'REDEEMED'] } } });
      if (mine >= c.perUserLimit) throw new AppError('COUPON_ALREADY_USED');
      discount = discountFor(c, course.price);
      if (discount.lte(0)) throw new AppError('COUPON_NO_DISCOUNT');
      couponCode = c.code;
    }
    const total = course.price.sub(discount);
    const min = await this.settings.number('gateway_min_amount', 10);
    if (total.gt(0) && total.lt(min)) throw new AppError('ORDER_TOTAL_BELOW_GATEWAY_MIN');
    return { courseId, listPrice: money(course.price)!, discountAmount: money(discount)!, totalAmount: money(total)!, couponCode, course };
  }

  /**
   * POST /orders (Idempotency-Key). The price the page showed is sent so a stale page fails (PRICE_MISMATCH);
   * a pending order for the same course and coupon is resumed; with another coupon it is replaced.
   */
  async createOrder(ctx: RequestCtx, d: { courseId: string; expectedPrice: number; couponCode?: string }) {
    const userId = ctx.userId!;
    const pending = await this.prisma.db.order.findFirst({ where: { userId, courseId: d.courseId, status: 'PENDING' }, include: { payments: { where: { status: 'ON_HOLD' }, select: { id: true } } } });
    if (pending?.payments.length) return this.orderView(pending.id, userId); // its payment waits for an admin: never replaced
    const pendingExpired = !!pending && pending.expiresAt <= new Date();
    const wantCode = d.couponCode?.trim().toUpperCase() || null;
    if (pending && !pendingExpired && (pending.couponCode ?? null) === wantCode && pending.listPrice.eq(d.expectedPrice)) return this.orderView(pending.id, userId);

    const q = await this.quote(userId, d.courseId, d.couponCode);
    const touchId = await this.analytics.lastTouchOf(userId); // metric #4: revenue by source
    const order = await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        // One pending order per course (DB guard): the old one ends first, which frees its coupon use.
        if (pending) await tx.order.update({ where: { id: pending.id }, data: { status: pendingExpired ? 'EXPIRED' : 'CANCELLED' } });
        // DB: EMAIL_NOT_VERIFIED, ALREADY_ENROLLED, OWN_COURSE, PRICE_MISMATCH, TOTAL_MISMATCH, COUPON_* (row-locked), gateway limits;
        // assigns ORD-YYYY-nnnnnn; a 0-BDT total is PAID at once (enrollment, receipt).
        const o = await tx.order.create({
          data: {
            userId, courseId: d.courseId, listPrice: d.expectedPrice, discountAmount: q.discountAmount, totalAmount: D(d.expectedPrice).sub(q.discountAmount),
            couponCode: q.couponCode, attributionTouchId: touchId, ip: ctx.ip, userAgent: ctx.userAgent?.slice(0, 500), courseTitle: q.course.title, expiresAt: new Date(),
          },
        });
        await this.marketing.remember(ctx, o.id);
        return o;
      },
      { action: 'ORDER_CREATED' },
    ).catch((e) => {
      if ((e as { code?: string }).code === 'P2002') throw new AppError('DUPLICATE'); // two tabs: one pending order per course (DB guard)
      throw e;
    });
    return this.orderView(order.id, userId);
  }

  async orderView(id: string, userId?: string) {
    const o = await this.prisma.db.order.findUnique({
      where: { id },
      include: { payments: { orderBy: { initiatedAt: 'asc' } }, refunds: { orderBy: { requestedAt: 'asc' } }, course: { select: { slug: true } } },
    });
    if (!o || (userId && o.userId !== userId)) throw new AppError('NOT_FOUND'); // ownership (S-07)
    const enrolled = !!(await this.prisma.db.enrollment.count({ where: { userId: o.userId, courseId: o.courseId, status: 'ACTIVE' } }));
    return {
      id: o.id, orderNo: o.orderNo, status: o.status, courseId: o.courseId, courseSlug: o.course.slug, courseTitle: o.courseTitle,
      listPrice: money(o.listPrice), discountAmount: money(o.discountAmount), totalAmount: money(o.totalAmount), refundedAmount: money(o.refundedAmount),
      couponCode: o.couponCode, currency: o.currency, expiresAt: o.expiresAt, paidAt: o.paidAt, createdAt: o.createdAt, enrolled,
      payments: o.payments.map((p) => ({ id: p.id, tranId: p.tranId, amount: money(p.amount), status: p.status, method: p.method, payerAccount: p.payerAccount, transactionId: p.method === 'BKASH' ? p.bankTranId : null, cardType: p.cardType, failureReason: p.failureReason, requiresReview: p.requiresReview, initiatedAt: p.initiatedAt, validatedAt: p.validatedAt, failedAt: p.failedAt })),
      refunds: o.refunds.map((r) => ({ id: r.id, amount: money(r.amount), status: r.status, method: r.method, requestedAt: r.requestedAt, completedAt: r.completedAt })),
    };
  }

  // ---- A-05 (platform admin) ----
  async adminOrders(q: PageQuery & { status?: string; q?: string; courseId?: string }) {
    const term = q.q?.trim();
    const where: Prisma.OrderWhereInput = {
      ...(q.status && { status: q.status as Prisma.OrderWhereInput['status'] }),
      courseId: q.courseId,
      ...(term && { OR: [{ orderNo: { contains: term.toUpperCase() } }, { user: { emailNormalized: { contains: term.toLowerCase() } } }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.order.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q), include: { user: { select: { id: true, fullName: true, email: true } }, payments: { orderBy: { initiatedAt: 'desc' }, take: 1, select: { status: true } } } }),
      this.prisma.db.order.count({ where }),
    ]);
    return pageOf(rows.map((o) => ({ id: o.id, orderNo: o.orderNo, status: o.status, user: o.user, courseId: o.courseId, courseTitle: o.courseTitle, totalAmount: money(o.totalAmount), refundedAmount: money(o.refundedAmount), couponCode: o.couponCode, paymentStatus: o.payments[0]?.status ?? null, createdAt: o.createdAt, paidAt: o.paidAt })), total, q);
  }

  /** W3-10: everything about one order: attempts, refunds, shares, ledger, raw gateway messages. */
  async adminOrder(id: string) {
    const base = await this.orderView(id);
    const o = await this.prisma.db.order.findUniqueOrThrow({ where: { id }, include: { user: { select: { id: true, fullName: true, email: true } }, attributionTouch: { select: { channel: true, utmCampaign: true } } } });
    const [earnings, ledger, gateway, redemption] = await Promise.all([
      this.prisma.db.teacherEarning.findMany({ where: { orderId: id }, orderBy: { createdAt: 'asc' } }),
      this.prisma.db.transactionLog.findMany({ where: { orderId: id }, orderBy: { id: 'asc' } }),
      this.prisma.db.paymentGatewayEvent.findMany({ where: { paymentId: { in: base.payments.map((p) => p.id) } }, orderBy: { id: 'asc' }, select: { id: true, eventType: true, tranId: true, gatewayStatus: true, amount: true, signatureValid: true, processingOutcome: true, processingError: true, receivedAt: true, payload: true } }),
      this.prisma.db.couponRedemption.findFirst({ where: { orderId: id } }),
    ]);
    return {
      ...base, user: o.user, attribution: o.attributionTouch, coupon: redemption && { couponId: redemption.couponId, status: redemption.status },
      earnings: earnings.map((e) => ({ teacherId: e.teacherId, entryType: e.entryType, baseAmount: money(e.baseAmount), sharePercent: e.sharePercent?.toFixed(2) ?? null, amount: money(e.amount), createdAt: e.createdAt })),
      ledger: ledger.map((l) => ({ id: String(l.id), txnType: l.txnType, debit: l.debitAccount, credit: l.creditAccount, amount: money(l.amount), teacherId: l.teacherId, occurredAt: l.occurredAt })),
      gatewayEvents: gateway.map((g) => ({ ...g, id: String(g.id), amount: money(g.amount) })),
    };
  }

  async myOrders(userId: string, q: PageQuery & { status?: string }) {
    const where: Prisma.OrderWhereInput = { userId, ...(q.status && { status: q.status as Prisma.OrderWhereInput['status'] }) };
    const [rows, total] = await Promise.all([
      this.prisma.db.order.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q), include: { payments: { orderBy: { initiatedAt: 'desc' }, take: 1, select: { status: true } } } }),
      this.prisma.db.order.count({ where }),
    ]);
    return pageOf(
      rows.map((o) => ({ id: o.id, orderNo: o.orderNo, status: o.status, courseId: o.courseId, courseTitle: o.courseTitle, totalAmount: money(o.totalAmount), refundedAmount: money(o.refundedAmount), paymentStatus: o.payments[0]?.status ?? null, createdAt: o.createdAt, paidAt: o.paidAt, expiresAt: o.expiresAt })),
      total,
      q,
    );
  }
}
