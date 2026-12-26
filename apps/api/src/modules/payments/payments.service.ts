import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Prisma, withAudit, withSystem } from '@shikhi/db';
import { createHash, randomBytes } from 'node:crypto';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { JobRegistry } from '../../jobs/job-registry';
import { PAYMENT_GATEWAY, type GatewayValidation, type PaymentGateway } from '../../ports/payment-gateway';
import { money } from '../courses/courses.service';
import { enqueue } from '../notifications/outbox';
import { PaymentMethodsService } from './payment-methods.service';

type GatewayEventType = Prisma.PaymentGatewayEventCreateInput['eventType'];
type Outcome = Prisma.PaymentGatewayEventCreateInput['processingOutcome'];
export type GatewayMessage = 'IPN' | 'SUCCESS_REDIRECT' | 'FAIL_REDIRECT' | 'CANCEL_REDIRECT';

/** Keys never stored (Arch §6: the store password never leaves the server). */
const SECRET_KEYS = /^(store_passwd|store_password|passwd|password)$/i;
const strip = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([k]) => !SECRET_KEYS.test(k)));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const newTranId = () => `T${Date.now().toString(36)}${randomBytes(6).toString('hex')}`.toUpperCase();

/**
 * payments, payment_gateway_events, refunds (X-01, X-02, A-05, A-06). The browser never reports an outcome:
 * only the IPN, the redirect handlers and reconciliation do, each after the gateway's validation API. All of them
 * share `settle()`, so whichever arrives first wins and the rest are no-ops. The DB does the rest on VALIDATED
 * (order PAID, enrollment, coupon, teacher shares, ledger, receipt) and catches duplicates and risky payments.
 */
@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly log = new Logger(PaymentsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobRegistry,
    private readonly methods: PaymentMethodsService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    this.registry.schedule({ id: 'payments.reconcile', queue: 'payments', every: 5 * 60_000 }, () => this.reconcile());
    this.registry.schedule({ id: 'orders.expire', queue: 'maintenance', every: 60_000 }, () => this.expireOrders());
    this.registry.handle('payments', 'REFUND_REQUESTED', (j) => this.sendGatewayRefund((j.data as { aggregateId: string }).aggregateId));
  }

  // ------------------------------------------------------------------ start (POST /orders/:id/pay)
  async pay(ctx: RequestCtx, orderId: string) {
    const o = await this.prisma.db.order.findUnique({ where: { id: orderId }, include: { user: { select: { fullName: true, email: true } } } });
    if (!o || o.userId !== ctx.userId) throw new AppError('NOT_FOUND');
    if (o.status !== 'PENDING') throw new AppError('ORDER_NOT_PAYABLE');
    await this.methods.require('SSLCOMMERZ');
    const tranId = newTranId();
    // DB: ORDER_EXPIRED, PAYMENT_AMOUNT_MISMATCH, PAYMENT_ATTEMPTS_EXCEEDED (order row locked).
    const payment = await withAudit(this.prisma.db, ctx, (tx) => tx.payment.create({ data: { orderId, tranId, amount: o.totalAmount } }), { action: 'PAYMENT_STARTED' });
    const base = `${this.env.API_PUBLIC_URL}/api/v1/payments/sslcommerz`;
    const request = { tranId, amount: money(o.totalAmount)!, currency: 'BDT' as const, productName: o.courseTitle, customer: { name: o.user.fullName, email: o.user.email }, urls: { success: `${base}/success`, fail: `${base}/fail`, cancel: `${base}/cancel`, ipn: `${base}/ipn` } };
    await this.event('INIT_REQUEST', { paymentId: payment.id, tranId, amount: o.totalAmount, payload: strip(request as unknown as Record<string, unknown>), outcome: 'PROCESSED' });
    try {
      const session = await this.gateway.initSession(request);
      await this.event('INIT_RESPONSE', { paymentId: payment.id, tranId, payload: strip(session.raw), outcome: 'PROCESSED' });
      await withAudit(this.prisma.db, ctx, (tx) => tx.payment.update({ where: { id: payment.id }, data: { status: 'PENDING', gatewaySessionKey: session.sessionKey } }), { action: 'PAYMENT_SESSION_CREATED' });
      return { paymentId: payment.id, tranId, gatewayUrl: session.gatewayUrl };
    } catch (e) {
      await withAudit(this.prisma.db, ctx, (tx) => tx.payment.update({ where: { id: payment.id }, data: { status: 'FAILED', failureReason: 'gateway session failed' } }), { action: 'PAYMENT_SESSION_FAILED' });
      this.log.error(`initSession ${tranId}: ${(e as Error).message}`);
      throw e;
    }
  }

  /**
   * Manual bKash (D-059): the student already sent the money and gives the number and transaction id. The payment waits
   * ON_HOLD for an admin (`review`); the DB queues the "needs review" email. `val_id` is unique, so an id works once.
   */
  async submitBkash(ctx: RequestCtx, orderId: string, d: { payerNumber: string; transactionId: string }) {
    const o = await this.prisma.db.order.findUnique({ where: { id: orderId } });
    if (!o || o.userId !== ctx.userId) throw new AppError('NOT_FOUND');
    if (o.status !== 'PENDING') throw new AppError('ORDER_NOT_PAYABLE');
    await this.methods.require('BKASH');
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const p = await tx.payment.create({ data: { orderId, tranId: newTranId(), amount: o.totalAmount, method: 'BKASH', payerAccount: d.payerNumber, bankTranId: d.transactionId, cardType: 'bKash' } });
        // The insert locked the order, so a second submission waits here and then sees the first.
        const waiting = await tx.$queryRaw<unknown[]>`SELECT id FROM payments WHERE order_id = ${orderId} AND status = 'ON_HOLD' FOR SHARE`;
        if (waiting.length) throw new AppError('ORDER_NOT_PAYABLE');
        await tx.payment.update({ where: { id: p.id }, data: { status: 'ON_HOLD', valId: `BKASH:${d.transactionId}`, validatedAmount: o.totalAmount, validatedCurrency: 'BDT', requiresReview: true } });
      },
      { action: 'BKASH_PAYMENT_SUBMITTED' },
    ).catch((e) => {
      if ((e as { code?: string }).code === 'P2002') throw new AppError('TRANSACTION_ID_USED');
      throw e;
    });
  }

  // ------------------------------------------------------------------ gateway messages
  /** IPN and the three browser redirects. Returns the order id (for the result page) when known. */
  async handle(kind: GatewayMessage, body: Record<string, string>, ip: string | null): Promise<{ orderId: string | null; outcome: Outcome }> {
    const tranId = body.tran_id ?? null;
    const valId = body.val_id ?? null;
    const dedupeKey = sha(`${kind}|${tranId}|${valId}|${body.status ?? ''}|${body.verify_sign ?? ''}`);
    const signatureValid = this.gateway.verifySignature(body); // stored with the raw row (frozen afterwards, DB)
    let eventId: bigint;
    try {
      eventId = (await this.event(kind, { tranId, valId, gatewayStatus: body.status, amount: body.amount ? new Prisma.Decimal(body.amount) : undefined, payload: strip(body), dedupeKey, ip, signatureValid, outcome: 'PENDING' })).id;
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e;
      const p = tranId ? await this.prisma.db.payment.findUnique({ where: { tranId } }) : null;
      return { orderId: p?.orderId ?? null, outcome: 'IGNORED_DUPLICATE' }; // same message twice
    }
    // Only the processing columns may change after the raw insert (trg_pge_bu).
    const finish = (outcome: Outcome, error?: string) =>
      withSystem(this.prisma.db, 'gateway', (tx) => tx.paymentGatewayEvent.update({ where: { id: eventId }, data: { processingOutcome: outcome, processingError: error?.slice(0, 1000), processedAt: new Date() } }));

    if (!signatureValid) {
      await finish('REJECTED_SIGNATURE', 'verify_sign mismatch');
      return { orderId: null, outcome: 'REJECTED_SIGNATURE' };
    }
    const payment = tranId ? await this.prisma.db.payment.findUnique({ where: { tranId } }) : null;
    if (!payment) {
      await finish('ERROR', 'unknown tran_id');
      return { orderId: null, outcome: 'ERROR' };
    }
    await withSystem(this.prisma.db, 'gateway', (tx) => tx.paymentGatewayEvent.update({ where: { id: eventId }, data: { paymentId: payment.id } }));
    try {
      let outcome: Outcome = 'PROCESSED';
      if (kind === 'FAIL_REDIRECT' || kind === 'CANCEL_REDIRECT' || (kind === 'IPN' && /^(FAILED|CANCELLED|EXPIRED)$/.test(body.status ?? ''))) {
        const status = kind === 'CANCEL_REDIRECT' || body.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED';
        await this.markUnpaid(payment.id, status, body.error ?? body.failedreason ?? null);
      } else if (valId) {
        outcome = await this.settle(payment.id, valId);
      }
      await finish(outcome);
      return { orderId: payment.orderId, outcome };
    } catch (e) {
      await finish('ERROR', (e as Error).message);
      throw e;
    }
  }

  /** Validation API → VALIDATED (or the DB's ON_HOLD / DUPLICATE). Idempotent; amount, currency and tran_id must match. */
  async settle(paymentId: string, valId: string): Promise<Outcome> {
    const p = await this.prisma.db.payment.findUniqueOrThrow({ where: { id: paymentId } });
    if (['VALIDATED', 'DUPLICATE', 'REJECTED', 'ON_HOLD'].includes(p.status)) return 'IGNORED_DUPLICATE';
    await this.event('VALIDATION_REQUEST', { paymentId, tranId: p.tranId, valId, payload: { val_id: valId }, outcome: 'PROCESSED' });
    const v = await this.gateway.validate(valId);
    await this.event('VALIDATION_RESPONSE', { paymentId, tranId: v.tranId, valId, gatewayStatus: v.status, amount: new Prisma.Decimal(v.amount || 0), payload: strip(v.raw), outcome: 'PROCESSED' });
    if (v.status !== 'VALID' && v.status !== 'VALIDATED') return 'PENDING';
    if (v.tranId !== p.tranId || v.currency !== 'BDT' || !new Prisma.Decimal(v.amount).eq(p.amount)) {
      await this.markUnpaid(paymentId, 'FAILED', `validation mismatch: ${v.tranId} ${v.amount} ${v.currency}`);
      return 'REJECTED_AMOUNT';
    }
    await this.validated(paymentId, valId, v);
    return 'PROCESSED';
  }

  private async validated(paymentId: string, valId: string, v: GatewayValidation) {
    // DB: PAYMENT_AMOUNT_MISMATCH re-check; risk_level 1 → ON_HOLD; order already paid → DUPLICATE; otherwise the order
    // trigger pays the order, enrolls, redeems the coupon, credits teachers, posts the ledger and queues the receipt (X-02).
    await withSystem(this.prisma.db, 'payment-validation', (tx) =>
      tx.payment.update({
        where: { id: paymentId },
        data: {
          status: 'VALIDATED', valId, validatedAmount: new Prisma.Decimal(v.amount), validatedCurrency: v.currency, storeAmount: v.storeAmount ? new Prisma.Decimal(v.storeAmount) : null,
          bankTranId: v.bankTranId, cardType: v.cardType, riskLevel: v.riskLevel, riskTitle: v.riskTitle, validatedAt: new Date(), lastCheckedAt: new Date(),
        },
      }),
    );
  }

  private markUnpaid(paymentId: string, status: 'FAILED' | 'CANCELLED' | 'EXPIRED', reason: string | null) {
    return withSystem(this.prisma.db, 'gateway', async (tx) => {
      const p = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
      if (p.status !== 'INITIATED' && p.status !== 'PENDING') return; // a later VALID still wins (DB allows FAILED → VALIDATED)
      await tx.payment.update({ where: { id: paymentId }, data: { status, failureReason: reason?.slice(0, 500), failedAt: new Date() } });
    });
  }

  // ------------------------------------------------------------------ A-05 review queue
  async adminPayments(tab: 'review' | 'duplicates' | 'stuck' | 'failed', page: number, pageSize: number) {
    let ids: string[];
    if (tab === 'review') ids = (await this.prisma.db.$queryRaw<{ id: string }[]>`SELECT id FROM v_payments_needing_review ORDER BY initiated_at DESC`).map((r) => r.id);
    else if (tab === 'stuck') ids = (await this.prisma.db.$queryRaw<{ id: string }[]>`SELECT id FROM v_stale_pending_payments ORDER BY initiated_at`).map((r) => r.id);
    else ids = (await this.prisma.db.payment.findMany({ where: { status: tab === 'duplicates' ? 'DUPLICATE' : { in: ['FAILED', 'CANCELLED', 'EXPIRED'] } }, orderBy: { initiatedAt: 'desc' }, select: { id: true } })).map((r) => r.id);
    const slice = ids.slice((page - 1) * pageSize, page * pageSize);
    const rows = await this.prisma.db.payment.findMany({ where: { id: { in: slice } }, include: { order: { select: { orderNo: true, userId: true, courseTitle: true, status: true, user: { select: { id: true, fullName: true, email: true } } } }, refunds: { where: { status: 'COMPLETED' }, select: { amount: true } } } });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const items = slice.map((id) => byId.get(id)!).map((p) => ({
      id: p.id, orderId: p.orderId, orderNo: p.order.orderNo, orderStatus: p.order.status, courseTitle: p.order.courseTitle, userId: p.order.userId, student: p.order.user, tranId: p.tranId,
      method: p.method, payerAccount: p.payerAccount, transactionId: p.method === 'BKASH' ? p.bankTranId : null,
      amount: money(p.amount), refunded: money(p.refunds.reduce((s, r) => s.add(r.amount), new Prisma.Decimal(0))), status: p.status, riskLevel: p.riskLevel, riskTitle: p.riskTitle,
      requiresReview: p.requiresReview, reviewNote: p.reviewNote, failureReason: p.failureReason, initiatedAt: p.initiatedAt, validatedAt: p.validatedAt,
    }));
    return { items, page, pageSize, total: ids.length };
  }

  /**
   * ON_HOLD → VALIDATED (pays the order, DB) or REJECTED (the gateway has the money: owed back). A refused bKash payment is
   * FAILED instead: nothing was confirmed, so no money is booked, the student is told why and may send the same id again.
   */
  async review(ctx: RequestCtx, paymentId: string, decision: 'release' | 'refuse', note: string) {
    const p = await this.prisma.db.payment.findUnique({ where: { id: paymentId } });
    if (!p) throw new AppError('NOT_FOUND');
    const refusedBkash = p.method === 'BKASH' && decision === 'refuse';
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const reviewed = { reviewedById: ctx.userId, reviewedAt: new Date(), reviewNote: note };
        const n = await tx.payment.updateMany({
          where: { id: paymentId, status: 'ON_HOLD' },
          data: refusedBkash
            ? { ...reviewed, status: 'FAILED', failureReason: note.slice(0, 500), requiresReview: false, valId: null, validatedAmount: null, validatedCurrency: null, validatedAt: null }
            : { ...reviewed, status: decision === 'release' ? 'VALIDATED' : 'REJECTED' },
        });
        if (!n.count) throw new AppError('PAYMENT_FINAL'); // someone else decided first
        if (refusedBkash) await enqueue(tx, { eventType: 'PAYMENT_REJECTED', aggregateType: 'payment', aggregateId: paymentId, dedupeKey: `payment_rejected:${paymentId}` });
      },
      { action: decision === 'release' ? 'PAYMENT_RELEASED' : 'PAYMENT_REFUSED', reason: note },
    );
    return (await this.adminPayments('review', 1, 1000)).items.find((x) => x.id === paymentId) ?? { id: paymentId, status: refusedBkash ? 'FAILED' : decision === 'release' ? 'VALIDATED' : 'REJECTED' };
  }

  // ------------------------------------------------------------------ jobs
  /** Every 5 min: attempts pending > 15 min are asked about (lost / late IPN); processing refunds are polled. */
  async reconcile() {
    const stale = await this.prisma.db.$queryRaw<{ id: string; tranId: string }[]>`SELECT id, tran_id AS tranId FROM v_stale_pending_payments LIMIT 100`;
    let settled = 0;
    for (const s of stale) {
      try {
        await this.event('TRANSACTION_QUERY', { paymentId: s.id, tranId: s.tranId, payload: { tran_id: s.tranId }, outcome: 'PROCESSED' });
        const found = (await this.gateway.queryTransaction(s.tranId)).find((x) => (x.status === 'VALID' || x.status === 'VALIDATED') && x.valId);
        if (found) {
          if ((await this.settle(s.id, found.valId!)) === 'PROCESSED') settled++;
        } else await withSystem(this.prisma.db, 'payments.reconcile', (tx) => tx.payment.update({ where: { id: s.id }, data: { lastCheckedAt: new Date() } }));
      } catch (e) {
        this.log.warn(`reconcile ${s.tranId}: ${(e as Error).message}`);
      }
    }
    const refunds = await this.pollRefunds();
    return { checked: stale.length, settled, refunds };
  }

  /** Every minute: PENDING orders past expires_at → EXPIRED (DB releases the coupon). Money arriving later still pays. */
  async expireOrders() {
    const due = await this.prisma.db.$queryRaw<{ id: string }[]>`SELECT id FROM v_orders_to_expire LIMIT 500`;
    for (const o of due)
      await withSystem(this.prisma.db, 'orders.expire', (tx) => tx.order.updateMany({ where: { id: o.id, status: 'PENDING' }, data: { status: 'EXPIRED' } }));
    return { expired: due.length };
  }

  // ------------------------------------------------------------------ refunds (A-06)
  async requestRefund(ctx: RequestCtx, d: { orderId: string; paymentId?: string; amount: number; reason: string; method: 'GATEWAY' | 'MANUAL'; revokeAccess?: boolean; overrideWindow?: boolean; overrideReason?: string; externalReference?: string }) {
    const order = await this.prisma.db.order.findUnique({ where: { id: d.orderId } });
    if (!order) throw new AppError('NOT_FOUND');
    const payment = d.paymentId
      ? await this.prisma.db.payment.findFirst({ where: { id: d.paymentId, orderId: d.orderId } })
      : await this.prisma.db.payment.findFirst({ where: { orderId: d.orderId, status: 'VALIDATED' } });
    if (!payment) throw new AppError('REFUND_PAYMENT_NOT_CAPTURED');
    if (payment.method === 'BKASH' && d.method === 'GATEWAY') throw new AppError('VALIDATION_FAILED', { fields: { method: 'INVALID' } }); // sent back by hand
    if (d.overrideWindow && !d.overrideReason) throw new AppError('VALIDATION_FAILED', { fields: { overrideReason: 'REQUIRED' } });
    const emptiesOrder = order.totalAmount.sub(order.refundedAmount).lte(d.amount); // the refund that empties the order ends access (DB doc default)
    const refund = await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        // DB: REFUND_EXCEEDS_PAID (order-locked, counts open refunds), REFUND_WINDOW_CLOSED, REFUND_PAYMENT_NOT_CAPTURED.
        const r = await tx.refund.create({
          data: { orderId: d.orderId, paymentId: payment.id, amount: d.amount, reason: d.reason, method: d.method, revokeAccess: d.revokeAccess ?? emptiesOrder, overrideWindow: !!d.overrideWindow, overrideReason: d.overrideReason, requestedById: ctx.userId! },
        });
        if (d.method === 'MANUAL' && d.externalReference)
          await tx.refund.update({ where: { id: r.id }, data: { status: 'COMPLETED', externalReference: d.externalReference, processedById: ctx.userId, completedAt: new Date() } });
        if (d.method === 'GATEWAY') await enqueue(tx, { eventType: 'REFUND_REQUESTED', aggregateType: 'refund', aggregateId: r.id });
        return r;
      },
      { action: 'REFUND_REQUESTED', reason: d.reason },
    );
    return this.refundView(refund.id);
  }

  /** Manual (bKash / bank): the admin records the reference → COMPLETED; triggers update the order, shares, ledger, access. */
  async completeManual(ctx: RequestCtx, id: string, externalReference: string) {
    const r = await this.prisma.db.refund.findUnique({ where: { id } });
    if (!r) throw new AppError('NOT_FOUND');
    if (r.status === 'COMPLETED') return this.refundView(id);
    await withAudit(this.prisma.db, ctx, (tx) => tx.refund.update({ where: { id }, data: { status: 'COMPLETED', externalReference, processedById: ctx.userId, completedAt: new Date() } }), { action: 'REFUND_COMPLETED' });
    return this.refundView(id);
  }

  async cancel(ctx: RequestCtx, id: string) {
    const r = await this.prisma.db.refund.findUnique({ where: { id } });
    if (!r) throw new AppError('NOT_FOUND');
    await withAudit(this.prisma.db, ctx, (tx) => tx.refund.update({ where: { id }, data: { status: 'CANCELLED', processedById: ctx.userId } }), { action: 'REFUND_CANCELLED' }); // DB: REFUND_INVALID_TRANSITION
    return this.refundView(id);
  }

  /** Worker: ask the gateway to refund; the poll in reconcile() completes it. Safe to re-run. */
  async sendGatewayRefund(refundId: string) {
    const r = await this.prisma.db.refund.findUnique({ where: { id: refundId }, include: { payment: true } });
    if (!r || r.status !== 'REQUESTED') return 'skipped';
    await this.event('REFUND_REQUEST', { paymentId: r.paymentId, tranId: r.payment.tranId, amount: r.amount, payload: { refund_id: r.id, amount: money(r.amount) }, outcome: 'PROCESSED' });
    const res = await this.gateway.refund({ bankTranId: r.payment.bankTranId ?? '', amount: money(r.amount)!, refundRef: r.id, remarks: r.reason.slice(0, 200) });
    await this.event('REFUND_RESPONSE', { paymentId: r.paymentId, tranId: r.payment.tranId, payload: strip(res.raw), outcome: 'PROCESSED' });
    await withSystem(this.prisma.db, 'refund', (tx) =>
      tx.refund.update({ where: { id: refundId }, data: res.status === 'FAILED' ? { status: 'FAILED', failureReason: 'gateway refused' } : { status: 'PROCESSING', gatewayRefundRef: res.gatewayRefundRef } }),
    );
    return res.status;
  }

  private async pollRefunds() {
    const open = await this.prisma.db.refund.findMany({ where: { status: 'PROCESSING', method: 'GATEWAY', gatewayRefundRef: { not: null } }, take: 100, include: { payment: { select: { tranId: true } } } });
    let completed = 0;
    for (const r of open) {
      const s = await this.gateway.refundStatus(r.gatewayRefundRef!);
      await this.event('REFUND_QUERY', { paymentId: r.paymentId, tranId: r.payment.tranId, payload: strip(s.raw), outcome: 'PROCESSED' });
      if (s.status === 'PROCESSING') continue;
      await withSystem(this.prisma.db, 'refund', (tx) =>
        tx.refund.update({ where: { id: r.id }, data: s.status === 'COMPLETED' ? { status: 'COMPLETED', processedById: r.requestedById, completedAt: new Date() } : { status: 'FAILED', failureReason: 'gateway refund failed' } }),
      );
      if (s.status === 'COMPLETED') completed++;
    }
    return completed;
  }

  async refundView(id: string) {
    const r = await this.prisma.db.refund.findUniqueOrThrow({ where: { id }, include: { order: { select: { orderNo: true, status: true, refundedAmount: true } } } });
    return {
      id: r.id, orderId: r.orderId, orderNo: r.order.orderNo, orderStatus: r.order.status, paymentId: r.paymentId, amount: money(r.amount), method: r.method, status: r.status,
      reason: r.reason, revokeAccess: r.revokeAccess, overrideWindow: r.overrideWindow, externalReference: r.externalReference, gatewayRefundRef: r.gatewayRefundRef,
      requestedAt: r.requestedAt, completedAt: r.completedAt, refundedTotal: money(r.order.refundedAmount),
    };
  }

  async listRefunds(q: { status?: string; page: number; pageSize: number }) {
    const where: Prisma.RefundWhereInput = q.status ? { status: q.status as Prisma.RefundWhereInput['status'] } : {};
    const [rows, total] = await Promise.all([
      this.prisma.db.refund.findMany({ where, orderBy: { requestedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true } }),
      this.prisma.db.refund.count({ where }),
    ]);
    return { items: await Promise.all(rows.map((r) => this.refundView(r.id))), page: q.page, pageSize: q.pageSize, total };
  }

  // ------------------------------------------------------------------ raw store
  private event(eventType: GatewayEventType, e: { paymentId?: string | null; tranId?: string | null; valId?: string | null; gatewayStatus?: string; amount?: Prisma.Decimal; payload: Record<string, unknown>; dedupeKey?: string; ip?: string | null; signatureValid?: boolean; outcome: Outcome }) {
    return withSystem(this.prisma.db, 'gateway', (tx) =>
      tx.paymentGatewayEvent.create({
        data: {
          eventType, paymentId: e.paymentId ?? null, tranId: e.tranId ?? null, valId: e.valId ?? null, gatewayStatus: e.gatewayStatus?.slice(0, 50), amount: e.amount,
          dedupeKey: e.dedupeKey ?? sha(`${eventType}|${e.tranId}|${Date.now()}|${randomBytes(8).toString('hex')}`), payload: e.payload as Prisma.InputJsonValue, ip: e.ip ?? null, signatureValid: e.signatureValid, processingOutcome: e.outcome,
        },
      }),
    );
  }
}
