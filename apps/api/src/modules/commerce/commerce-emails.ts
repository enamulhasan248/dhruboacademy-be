import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Job } from 'bullmq';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { JobRegistry } from '../../jobs/job-registry';
import { TIME_ZONE } from '../../jobs/queues';
import { NotificationsService } from '../notifications/notifications.service';

interface OutboxJob {
  outboxId: string;
  aggregateId: string;
  payload: Record<string, unknown>;
}

const amount = (d: { toFixed: (n: number) => string }) => Number(d.toFixed(2)).toLocaleString('en-US', { minimumFractionDigits: 2 });

/** Emails for order and payment events (X-07): receipt, refund notice, payment-review alert, refused bKash payment. */
@Injectable()
export class CommerceEmails implements OnModuleInit {
  constructor(
    private readonly registry: JobRegistry,
    private readonly prisma: PrismaService,
    private readonly mail: NotificationsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    this.registry.handle('email', 'ORDER_PAID', (j: Job<OutboxJob>) => this.receipt(j.data));
    this.registry.handle('email', 'REFUND_COMPLETED', (j: Job<OutboxJob>) => this.refund(j.data));
    this.registry.handle('email', 'PAYMENT_NEEDS_REVIEW', (j: Job<OutboxJob>) => this.review(j.data));
    this.registry.handle('email', 'PAYMENT_REJECTED', (j: Job<OutboxJob>) => this.rejected(j.data));
  }

  async receipt(d: OutboxJob) {
    const o = await this.prisma.db.order.findUnique({ where: { id: d.aggregateId }, include: { user: true, course: { select: { slug: true } }, payments: { where: { status: 'VALIDATED', method: 'BKASH' }, select: { id: true } } } });
    if (!o?.paidAt) return 'skipped';
    const l = o.user.preferredLocale;
    return this.mail.sendEmail({
      template: 'receipt', locale: l, to: o.user.email, userId: o.userId, dedupeKey: `receipt:${o.id}`, // never twice (Arch §9)
      data: { name: o.user.fullName, orderNo: o.orderNo, courseTitle: o.courseTitle, amount: amount(o.totalAmount), paidAt: o.paidAt.toLocaleString(l === 'bn' ? 'bn-BD' : 'en-GB', { timeZone: TIME_ZONE }), url: `${this.env.WEB_ORIGIN}/${l}/learn/${o.course.slug}`, approved: o.payments.length > 0 },
    });
  }

  async refund(d: OutboxJob) {
    const r = await this.prisma.db.refund.findUnique({ where: { id: d.aggregateId }, include: { order: { include: { user: true } } } });
    if (!r || r.status !== 'COMPLETED') return 'skipped';
    const u = r.order.user;
    return this.mail.sendEmail({
      template: 'refund_notice', locale: u.preferredLocale, to: u.email, userId: u.id, dedupeKey: `refund:${r.id}`,
      data: { name: u.fullName, orderNo: r.order.orderNo, courseTitle: r.order.courseTitle, amount: amount(r.amount), accessEnded: r.revokeAccess, url: `${this.env.WEB_ORIGIN}/${u.preferredLocale}/account/orders/${r.orderId}` },
    });
  }

  async review(d: OutboxJob) {
    const p = await this.prisma.db.payment.findUnique({ where: { id: d.aggregateId }, include: { order: { select: { orderNo: true } } } });
    if (!p) return 'skipped';
    // Only people who can approve it (menu permissions, D-059).
    const admins = (await this.prisma.db.user.findMany({ where: { role: 'PLATFORM_ADMIN', status: 'ACTIVE' } })).filter((a) => a.isSuperAdmin || (Array.isArray(a.permissions) && a.permissions.includes('admin.payments.release')));
    const status = p.method === 'BKASH' && p.status === 'ON_HOLD' ? `waiting for approval (bKash ${p.bankTranId})` : String(d.payload.status ?? p.status);
    for (const a of admins)
      await this.mail.sendEmail({
        template: 'payment_review', locale: a.preferredLocale, to: a.email, userId: a.id, dedupeKey: `payment_review:${d.outboxId}:${a.id}`,
        data: { name: a.fullName, orderNo: p.order.orderNo, status, amount: amount(p.amount), url: `${this.env.WEB_ORIGIN}/${a.preferredLocale}/admin/payments` },
      });
    return admins.length;
  }

  async rejected(d: OutboxJob) {
    const p = await this.prisma.db.payment.findUnique({ where: { id: d.aggregateId }, include: { order: { include: { user: true, course: { select: { slug: true } } } } } });
    if (!p || p.status !== 'FAILED') return 'skipped';
    const u = p.order.user;
    return this.mail.sendEmail({
      template: 'payment_rejected', locale: u.preferredLocale, to: u.email, userId: u.id, dedupeKey: `payment_rejected:${p.id}`,
      data: { name: u.fullName, orderNo: p.order.orderNo, courseTitle: p.order.courseTitle, amount: amount(p.amount), transactionId: p.bankTranId ?? '', reason: p.reviewNote ?? '', url: `${this.env.WEB_ORIGIN}/${u.preferredLocale}/checkout/${p.order.course.slug}` },
    });
  }
}
