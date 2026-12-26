import { Injectable } from '@nestjs/common';
import { withAudit, type Prisma } from '@shikhi/db';
import { randomBytes } from 'node:crypto';
import { CourseAccessService } from '../../common/auth/course-access.service';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { CourseCache } from './course-cache';
import type { CouponDto, CreateCourseDto, UpdateCourseDto, UpdateCouponDto } from './courses.dto';

type Tx = Prisma.TransactionClient;
type CourseRow = Prisma.CourseGetPayload<object>;

export const money = (d: Prisma.Decimal | null | undefined) => (d == null ? null : d.toFixed(2));

export const THUMBNAIL_MAX_BYTES = 5 * 1024 * 1024;

/** The stored hashtags column (JSON array or NULL) as a list. */
export const tagsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function slugify(title: string) {
  const base = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return base || 'course'; // Bangla titles have no Latin letters
}

const isSlugClash = (e: unknown) => {
  const x = e as { code?: string; meta?: { driverAdapterError?: { cause?: { originalMessage?: string } } } };
  return x.code === 'P2002' || /^SLUG_TAKEN/.test(x.meta?.driverAdapterError?.cause?.originalMessage ?? '');
};

/** T-02, CA-01…CA-03, A-03 (courses, course_teachers, slug redirects). */
@Injectable()
export class CoursesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: CourseAccessService,
    private readonly cache: CourseCache,
  ) {}

  view(c: CourseRow, myRole: 'TEACHER' | 'COURSE_ADMIN' | 'PLATFORM_ADMIN' | null) {
    return {
      id: c.id, slug: c.slug, title: c.title, subtitle: c.subtitle, overview: c.overview, language: c.language, hashtags: tagsOf(c.hashtags),
      price: money(c.price), currency: c.currency, status: c.status, thumbnailMediaId: c.thumbnailMediaId,
      courseAdminId: c.courseAdminId, publishedAt: c.publishedAt, deletedAt: c.deletedAt, lockVersion: c.lockVersion,
      createdAt: c.createdAt, updatedAt: c.updatedAt, myRole,
    };
  }

  async myRole(ctx: RequestCtx, courseId: string) {
    if (ctx.role === 'PLATFORM_ADMIN') return (await this.access.roleOf(ctx.userId!, courseId)) ?? 'PLATFORM_ADMIN';
    return this.access.roleOf(ctx.userId!, courseId);
  }

  async require(courseId: string) {
    const c = await this.prisma.db.course.findFirst({ where: { id: courseId, deletedAt: null } });
    if (!c) throw new AppError('NOT_FOUND');
    return c;
  }

  /**
   * No two live courses share a title (letter case ignored). Compared here because the DB collation also ignores some Bangla signs.
   * shortcut: no DB constraint, so two requests at the same instant can both pass; add a unique column if that ever happens.
   */
  private async requireFreeTitle(title: string, exceptId?: string) {
    const rows = await this.prisma.db.course.findMany({ where: { title, deletedAt: null, id: { not: exceptId } }, select: { title: true } });
    if (rows.some((c) => c.title.toLowerCase() === title.toLowerCase())) throw new AppError('DUPLICATE', { fields: { title: 'TAKEN' } });
  }

  // ---- T-02 ----
  async create(ctx: RequestCtx, d: CreateCourseDto) {
    await this.requireFreeTitle(d.title);
    const base = d.slug ?? slugify(d.title);
    for (let attempt = 0; ; attempt++) {
      const slug = attempt === 0 ? base : `${base.slice(0, 150)}-${randomBytes(3).toString('hex')}`;
      try {
        const c = await withAudit(
          this.prisma.db,
          ctx,
          (tx) => tx.course.create({ data: { slug, title: d.title, subtitle: d.subtitle, overview: d.overview as Prisma.InputJsonValue, language: d.language, hashtags: d.hashtags, price: 0, courseAdminId: ctx.userId!, createdById: ctx.userId! } }),
          { action: 'COURSE_CREATED' },
        );
        return this.view(c, 'COURSE_ADMIN'); // creator = course admin (Spec decision #8; trigger adds them as teacher)
      } catch (e) {
        if (!isSlugClash(e)) throw e;
        if (d.slug || attempt >= 3) throw new AppError('SLUG_TAKEN');
      }
    }
  }

  async studioList(ctx: RequestCtx) {
    const rows = await this.prisma.db.course.findMany({
      where: { deletedAt: null, teachers: { some: { userId: ctx.userId!, status: 'ACTIVE' } } },
      orderBy: { updatedAt: 'desc' },
      include: { _count: { select: { enrollments: { where: { status: 'ACTIVE' } } } } },
    });
    return rows.map((c) => ({ ...this.view(c, c.courseAdminId === ctx.userId ? 'COURSE_ADMIN' : 'TEACHER'), students: c._count.enrollments }));
  }

  async studioDetail(ctx: RequestCtx, courseId: string) {
    return this.view(await this.require(courseId), await this.myRole(ctx, courseId));
  }

  async update(ctx: RequestCtx, courseId: string, d: UpdateCourseDto) {
    // CA-03: only the course admin or a platform admin sets the price; to others the field simply doesn't exist.
    if (d.price !== undefined && ctx.role !== 'PLATFORM_ADMIN' && (await this.myRole(ctx, courseId)) === 'TEACHER') throw new AppError('VALIDATION_FAILED', { fields: { price: 'NOT_ALLOWED' } });
    const course = await this.require(courseId);
    // Only a new title is checked: courses that already shared a name stay editable.
    if (d.title && d.title !== course.title) await this.requireFreeTitle(d.title, courseId);
    if (d.thumbnailMediaId) await this.requireImage(courseId, d.thumbnailMediaId);
    const { lockVersion, overview, ...rest } = d;
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const r = await tx.course.updateMany({
          where: { id: courseId, lockVersion },
          data: { ...rest, ...(overview !== undefined && { overview: overview as Prisma.InputJsonValue }), lockVersion: { increment: 1 } },
        });
        if (r.count === 0) throw new AppError('STALE_WRITE');
        // Thumbnails are the one kind of course file served publicly (images only, DB CHECK).
        if (d.thumbnailMediaId) await tx.mediaAsset.update({ where: { id: d.thumbnailMediaId }, data: { visibility: 'PUBLIC' } });
        if (course.status !== 'DRAFT') await this.cache.changed(tx, courseId);
      },
      { action: d.price !== undefined ? 'COURSE_PRICE_CHANGED' : 'COURSE_UPDATED' },
    ).catch((e) => {
      throw isSlugClash(e) ? new AppError('SLUG_TAKEN') : e;
    });
    await this.cache.dropOutline(courseId);
    return this.studioDetail(ctx, courseId);
  }

  // ---- CA-02 / A-03 ----
  async setStatus(ctx: RequestCtx, courseId: string, status: 'PUBLISHED' | 'UNPUBLISHED', reason?: string) {
    const c = await this.require(courseId);
    if (c.status === status) return this.view(c, await this.myRole(ctx, courseId));
    if (status === 'UNPUBLISHED' && c.status === 'DRAFT') throw new AppError('VALIDATION_FAILED', { fields: { status: 'INVALID' } });
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.course.update({ where: { id: courseId }, data: { status, lockVersion: { increment: 1 } } }); // DB: COURSE_HAS_NO_PUBLISHED_LESSONS
        await this.cache.changed(tx, courseId, status === 'PUBLISHED' ? 'COURSE_PUBLISHED' : 'COURSE_CHANGED');
      },
      { action: status === 'PUBLISHED' ? 'COURSE_PUBLISHED' : 'COURSE_UNPUBLISHED', reason },
    );
    await this.cache.dropOutline(courseId);
    return this.studioDetail(ctx, courseId);
  }

  async softDelete(ctx: RequestCtx, courseId: string, reason: string) {
    await this.require(courseId);
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        // DB: COURSE_HAS_ACTIVE_ENROLLMENTS (unpublish instead); a published course becomes UNPUBLISHED.
        await tx.course.update({ where: { id: courseId }, data: { deletedAt: new Date(), deletedById: ctx.userId, deleteReason: reason } });
        await this.cache.changed(tx, courseId);
      },
      { action: 'COURSE_DELETED', reason },
    );
    await Promise.all([this.cache.dropOutline(courseId), this.access.bust(courseId)]);
  }

  // ---- CA-01 ----
  async teachers(courseId: string) {
    const rows = await this.prisma.db.courseTeacher.findMany({
      where: { courseId },
      orderBy: [{ status: 'asc' }, { displayOrder: 'asc' }, { addedAt: 'asc' }],
      include: { user: { select: { id: true, fullName: true, email: true } }, course: { select: { courseAdminId: true } } },
    });
    return rows.map((t) => ({ userId: t.userId, fullName: t.user.fullName, email: t.user.email, status: t.status, isCourseAdmin: t.course.courseAdminId === t.userId, addedAt: t.addedAt, removedAt: t.removedAt }));
  }

  async addTeacher(ctx: RequestCtx, courseId: string, userId: string) {
    await this.require(courseId);
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const existing = await tx.courseTeacher.findUnique({ where: { courseId_userId: { courseId, userId } } });
        if (existing?.status === 'ACTIVE') return;
        if (existing) await tx.courseTeacher.update({ where: { id: existing.id }, data: { status: 'ACTIVE', addedById: ctx.userId!, addedAt: new Date() } });
        else await tx.courseTeacher.create({ data: { courseId, userId, addedById: ctx.userId! } }); // DB: TEACHER_ROLE_REQUIRED
        await this.cache.changed(tx, courseId);
      },
      { action: 'COURSE_TEACHER_ADDED' },
    );
    await this.access.bust(courseId);
    return this.teachers(courseId);
  }

  async removeTeacher(ctx: RequestCtx, courseId: string, userId: string) {
    const t = await this.prisma.db.courseTeacher.findUnique({ where: { courseId_userId: { courseId, userId } } });
    if (!t) throw new AppError('NOT_FOUND');
    if (t.status === 'ACTIVE')
      await withAudit(
        this.prisma.db,
        ctx,
        async (tx) => {
          await tx.courseTeacher.update({ where: { id: t.id }, data: { status: 'REMOVED', removedById: ctx.userId } }); // DB: CANNOT_REMOVE_COURSE_ADMIN
          await this.cache.changed(tx, courseId);
        },
        { action: 'COURSE_TEACHER_REMOVED' },
      );
    await this.access.bust(courseId);
    return this.teachers(courseId);
  }

  async searchTeachers(ctx: RequestCtx, q?: string) {
    const isCourseAdmin = ctx.role === 'PLATFORM_ADMIN' || (await this.prisma.db.course.count({ where: { courseAdminId: ctx.userId!, deletedAt: null } })) > 0;
    if (!isCourseAdmin) throw new AppError('NOT_FOUND');
    return this.prisma.db.user.findMany({
      where: { role: 'TEACHER', status: 'ACTIVE', ...(q && { OR: [{ fullName: { contains: q } }, { emailNormalized: { contains: q.toLowerCase() } }] }) },
      select: { id: true, fullName: true, email: true },
      orderBy: { fullName: 'asc' },
      take: 20,
    });
  }

  // ---- CA-03 coupons ----
  async coupons(courseId: string) {
    const rows = await this.prisma.db.coupon.findMany({ where: { courseId, deletedAt: null }, orderBy: { createdAt: 'desc' } });
    return rows.map((c) => this.couponView(c));
  }

  async createCoupon(ctx: RequestCtx, courseId: string, d: CouponDto) {
    await this.require(courseId);
    this.checkCoupon(d);
    const c = await withAudit(
      this.prisma.db,
      ctx,
      (tx) => tx.coupon.create({ data: { ...d, courseId, perUserLimit: d.perUserLimit ?? 1, createdById: ctx.userId! } }), // DB: COUPON_FORBIDDEN
      { action: 'COUPON_CREATED' },
    ).catch((e) => {
      throw (e as { code?: string }).code === 'P2002' ? new AppError('DUPLICATE', { fields: { code: 'TAKEN' } }) : e;
    });
    return this.couponView(c);
  }

  /** A-06: every coupon; platform-wide ones have no course. */
  async allCoupons(q: { courseId?: string; page: number; pageSize: number }) {
    const where: Prisma.CouponWhereInput = { deletedAt: null, ...(q.courseId === 'platform' ? { courseId: null } : q.courseId ? { courseId: q.courseId } : {}) };
    const [rows, total] = await Promise.all([this.prisma.db.coupon.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }), this.prisma.db.coupon.count({ where })]);
    return { items: rows.map((c) => this.couponView(c)), page: q.page, pageSize: q.pageSize, total };
  }

  /** Platform coupon (courseId null) or a coupon for any course, by a platform admin (DB: COUPON_FORBIDDEN otherwise). */
  async createAnyCoupon(ctx: RequestCtx, courseId: string | null, d: CouponDto) {
    if (courseId) return this.createCoupon(ctx, courseId, d);
    this.checkCoupon(d);
    const c = await withAudit(this.prisma.db, ctx, (tx) => tx.coupon.create({ data: { ...d, courseId: null, perUserLimit: d.perUserLimit ?? 1, createdById: ctx.userId! } }), { action: 'COUPON_CREATED' }).catch((e) => {
      throw (e as { code?: string }).code === 'P2002' ? new AppError('DUPLICATE', { fields: { code: 'TAKEN' } }) : e;
    });
    return this.couponView(c);
  }

  async updateCoupon(ctx: RequestCtx, couponId: string, d: UpdateCouponDto) {
    const c = await withAudit(this.prisma.db, ctx, (tx) => tx.coupon.update({ where: { id: couponId }, data: d }), { action: 'COUPON_UPDATED' }); // DB: COUPON_IN_USE, COUPON_LIMIT_BELOW_USAGE
    return this.couponView(c);
  }

  couponView(c: Prisma.CouponGetPayload<object>) {
    return {
      id: c.id, code: c.code, courseId: c.courseId, discountType: c.discountType, discountValue: money(c.discountValue),
      maxDiscountAmount: money(c.maxDiscountAmount), minOrderAmount: money(c.minOrderAmount), maxRedemptions: c.maxRedemptions,
      perUserLimit: c.perUserLimit, activeRedemptions: c.activeRedemptions, startsAt: c.startsAt, endsAt: c.endsAt,
      isActive: c.isActive, description: c.description, createdAt: c.createdAt,
    };
  }

  private checkCoupon(d: CouponDto) {
    if (d.discountType === 'PERCENT' && d.discountValue > 100) throw new AppError('VALIDATION_FAILED', { fields: { discountValue: 'INVALID' } });
    if (d.startsAt && d.endsAt && d.endsAt <= d.startsAt) throw new AppError('VALIDATION_FAILED', { fields: { endsAt: 'INVALID' } });
  }

  private async requireImage(courseId: string, mediaId: string) {
    const m = await this.prisma.db.mediaAsset.findUnique({ where: { id: mediaId } });
    if (!m || m.courseId !== courseId || m.status === 'DELETED') throw new AppError('VALIDATION_FAILED', { fields: { thumbnailMediaId: 'INVALID' } });
    if (m.kind !== 'IMAGE') throw new AppError('MEDIA_KIND_MISMATCH');
    // Course thumbnails: at most 5 MB (client update 2026-12-19); other course images keep the media limit.
    if (Number(m.sizeBytes ?? 0) > THUMBNAIL_MAX_BYTES) throw new AppError('VALIDATION_FAILED', { fields: { thumbnailMediaId: 'FILE_TOO_LARGE' }, maxBytes: THUMBNAIL_MAX_BYTES });
    if (m.status !== 'READY') throw new AppError('MEDIA_NOT_READY');
  }

  // ---- A-03 (platform admin) ----
  async adminList(q: { status?: 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED'; deleted?: boolean; q?: string; page: number; pageSize: number }) {
    const where: Prisma.CourseWhereInput = {
      status: q.status,
      deletedAt: q.deleted ? { not: null } : null,
      ...(q.q && { OR: [{ title: { contains: q.q } }, { slug: { contains: q.q.toLowerCase() } }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.course.findMany({ where, orderBy: { updatedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { courseAdmin: { select: { id: true, fullName: true } }, _count: { select: { enrollments: { where: { status: 'ACTIVE' } } } } } }),
      this.prisma.db.course.count({ where }),
    ]);
    return { items: rows.map((c) => ({ ...this.view(c, 'PLATFORM_ADMIN'), courseAdmin: c.courseAdmin, students: c._count.enrollments })), page: q.page, pageSize: q.pageSize, total };
  }

  async adminDetail(courseId: string) {
    const c = await this.prisma.db.course.findUnique({ where: { id: courseId }, include: { courseAdmin: { select: { id: true, fullName: true, email: true } } } });
    if (!c) throw new AppError('NOT_FOUND');
    return { ...this.view(c, 'PLATFORM_ADMIN'), courseAdmin: c.courseAdmin, teachers: await this.teachers(courseId) };
  }

  /** A-03: one UPDATE; the trigger (re)activates the new admin as a teacher; the old admin stays a teacher. */
  async reassignAdmin(ctx: RequestCtx, courseId: string, userId: string, reason: string) {
    const c = await this.prisma.db.course.findUnique({ where: { id: courseId } });
    if (!c) throw new AppError('NOT_FOUND');
    if (c.courseAdminId !== userId)
      await withAudit(this.prisma.db, ctx, (tx) => tx.course.update({ where: { id: courseId }, data: { courseAdminId: userId, lockVersion: { increment: 1 } } }), { action: 'COURSE_ADMIN_REASSIGNED', reason }); // DB: INVALID_COURSE_ADMIN
    await this.access.bust(courseId);
    return this.adminDetail(courseId);
  }

  /** For other modules: invalidate public caches inside their transaction. */
  changed(tx: Tx, courseId: string) {
    return this.cache.changed(tx, courseId);
  }

  dropOutline(courseId: string) {
    return this.cache.dropOutline(courseId);
  }
}
