import { Injectable } from '@nestjs/common';
import { withAudit, withSystem, type Prisma } from '@shikhi/db';
import { AppError } from '../../common/errors';
import { pageOf, skipTake, type PageQuery } from '../../common/pagination';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { MarketingService } from '../marketing/marketing.service';
import { enqueue } from '../notifications/outbox';

const reviewInclude = { user: { select: { fullName: true } }, course: { select: { id: true, slug: true, title: true } } } as const;
type ReviewRow = Prisma.CourseReviewGetPayload<{ include: typeof reviewInclude }>;

/** Brief NEW items: course reviews (Q3) and the contact form (Q12). */
@Injectable()
export class CommunityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly marketing: MarketingService,
  ) {}

  private view(r: ReviewRow) {
    return { id: r.id, rating: r.rating, body: r.body, status: r.status, author: { fullName: r.user.fullName }, course: r.course, createdAt: r.createdAt, updatedAt: r.updatedAt };
  }

  /** Public: visible reviews, newest first (course page, home strip). Only published courses. */
  async publicList(q: PageQuery & { courseId?: string; minRating?: number }) {
    const where: Prisma.CourseReviewWhereInput = {
      status: 'VISIBLE',
      courseId: q.courseId,
      ...(q.minRating && { rating: { gte: q.minRating } }),
      course: { status: 'PUBLISHED', deletedAt: null },
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.courseReview.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q), include: reviewInclude }),
      this.prisma.db.courseReview.count({ where }),
    ]);
    return pageOf(rows.map((r) => this.view(r)), total, q);
  }

  async mine(ctx: RequestCtx, courseId: string) {
    const r = await this.prisma.db.courseReview.findUnique({ where: { courseId_userId: { courseId, userId: ctx.userId! } }, include: reviewInclude });
    return r ? this.view(r) : null;
  }

  /** Write my review, once: a second one hits the unique (course, student) key → DUPLICATE. Only students with an ACTIVE enrollment (not teachers of the course). */
  async create(ctx: RequestCtx, courseId: string, d: { rating: number; body?: string }) {
    const userId = ctx.userId!;
    const enrolled = await this.prisma.db.enrollment.count({ where: { userId, courseId, status: 'ACTIVE' } });
    if (!enrolled) throw new AppError('NOT_ENROLLED');
    const body = d.body?.trim() || null;
    const r = await withAudit(
      this.prisma.db,
      ctx,
      (tx) => tx.courseReview.create({ data: { courseId, userId, rating: d.rating, body }, include: reviewInclude }),
      { action: 'REVIEW_SAVED' },
    );
    return this.view(r);
  }

  async adminList(q: PageQuery & { courseId?: string; status?: 'VISIBLE' | 'HIDDEN' }) {
    const where: Prisma.CourseReviewWhereInput = { courseId: q.courseId, status: q.status };
    const [rows, total] = await Promise.all([
      this.prisma.db.courseReview.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q), include: reviewInclude }),
      this.prisma.db.courseReview.count({ where }),
    ]);
    return pageOf(rows.map((r) => ({ ...this.view(r), hiddenReason: r.hiddenReason })), total, q);
  }

  /** Moderation: hide (reason required, CHECK) or show again. */
  async setVisibility(ctx: RequestCtx, id: string, hide: boolean, reason?: string) {
    if (!(await this.prisma.db.courseReview.count({ where: { id } }))) throw new AppError('NOT_FOUND');
    const r = await withAudit(
      this.prisma.db,
      ctx,
      (tx) =>
        tx.courseReview.update({
          where: { id },
          data: hide ? { status: 'HIDDEN', hiddenReason: reason, hiddenById: ctx.userId } : { status: 'VISIBLE', hiddenReason: null, hiddenById: null },
          include: reviewInclude,
        }),
      { action: hide ? 'REVIEW_HIDDEN' : 'REVIEW_SHOWN', reason },
    );
    return this.view(r);
  }

  // ---- contact form ----
  async contact(ctx: RequestCtx, d: { name: string; email?: string; phone?: string; message: string; locale?: 'en' | 'bn'; eventId?: string }) {
    // Phone is stored in one form (+8801XXXXXXXXX) so the inbox can call or WhatsApp it directly.
    const phone = d.phone ? `+880${d.phone.replace(/^(\+?880|0)/, '')}` : null;
    await withSystem(this.prisma.db, 'contact-form', async (tx) => {
      const m = await tx.contactMessage.create({ data: { name: d.name, email: d.email ?? null, phone, message: d.message, locale: 'en', userId: ctx.userId ?? null } });
      await this.marketing.remember(ctx, m.id, d.eventId);
      await enqueue(tx, { eventType: 'CONTACT_RECEIVED', aggregateType: 'contact_message', aggregateId: m.id });
    });
  }

  async contactList(q: PageQuery & { status?: 'NEW' | 'HANDLED' }) {
    const where = { status: q.status };
    const [rows, total] = await Promise.all([
      this.prisma.db.contactMessage.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.db.contactMessage.count({ where }),
    ]);
    return pageOf(rows, total, q);
  }

  async handleContact(ctx: RequestCtx, id: string) {
    const m = await this.prisma.db.contactMessage.findUnique({ where: { id } });
    if (!m) throw new AppError('NOT_FOUND');
    if (m.status === 'HANDLED') return m;
    return withAudit(this.prisma.db, ctx, (tx) => tx.contactMessage.update({ where: { id }, data: { status: 'HANDLED', handledAt: new Date(), handledById: ctx.userId } }));
  }
}
