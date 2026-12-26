import { Inject, Injectable } from '@nestjs/common';
import { withAudit, type Prisma } from '@shikhi/db';
import type { AuthUser as AuthUserDto, Page } from '@shikhi/shared';
import { AppError } from '../../common/errors';
import { pageOf, skipTake, type PageQuery } from '../../common/pagination';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { enqueue } from '../notifications/outbox';
import { PermissionsService } from '../permissions/permissions.service';

type Tx = Prisma.TransactionClient;
type Role = 'STUDENT' | 'TEACHER' | 'PLATFORM_ADMIN';

const TEMP_PASSWORD_HOURS = 72; // T-01

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Owns `users` (A-01, A-02, S-01). Auth reads and writes credential columns only through these methods. */
@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
    private readonly perms: PermissionsService,
  ) {}

  /** Stable public avatar URL (D-043 redirect to a short signed URL). */
  avatarUrl(mediaId: string | null) {
    return mediaId ? `${this.env.API_PUBLIC_URL}/api/v1/media/${mediaId}/public` : null;
  }

  // ---- reads ----
  findByEmail(email: string) {
    return this.prisma.db.user.findUnique({ where: { emailNormalized: normalizeEmail(email) } });
  }

  findById(id: string) {
    return this.prisma.db.user.findUnique({ where: { id } });
  }

  async emailTaken(email: string, exceptId?: string) {
    const u = await this.findByEmail(email);
    return !!u && u.id !== exceptId;
  }

  /** `AuthUser` as the web expects it (packages/shared types.ts), incl. course roles. */
  async authUser(id: string): Promise<AuthUserDto> {
    const u = await this.prisma.db.user.findUnique({
      where: { id },
      include: {
        teaching: { where: { status: 'ACTIVE', course: { deletedAt: null } }, select: { courseId: true, course: { select: { courseAdminId: true } } } },
      },
    });
    if (!u) throw new AppError('NOT_FOUND');
    return {
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      role: u.role,
      status: u.status,
      preferredLocale: u.preferredLocale,
      emailVerifiedAt: u.emailVerifiedAt?.toISOString() ?? null,
      mustChangePassword: u.mustChangePassword,
      tempPasswordExpiresAt: u.tempPasswordExpiresAt?.toISOString() ?? null,
      avatarUrl: this.avatarUrl(u.avatarMediaId),
      bio: u.bio,
      headline: u.headline,
      courseRoles: u.teaching.map((t) => ({ courseId: t.courseId, role: t.course.courseAdminId === u.id ? 'COURSE_ADMIN' : 'TEACHER' })),
      isSuperAdmin: u.isSuperAdmin,
      permissions: this.perms.keysFor(u),
    };
  }

  // ---- credential writes (called by auth inside its transaction) ----
  createStudent(tx: Tx, d: { email: string; fullName: string; passwordHash: string; preferredLocale: 'en' | 'bn' }) {
    return tx.user.create({ data: { ...d, email: d.email.trim(), role: 'STUDENT' } });
  }

  setPassword(tx: Tx, id: string, passwordHash: string, temp?: { expiresAt: Date }) {
    return tx.user.update({
      where: { id },
      data: { passwordHash, mustChangePassword: !!temp, tempPasswordExpiresAt: temp?.expiresAt ?? null, failedLoginCount: 0, lockedUntil: null },
    });
  }

  loginFailed(tx: Tx, id: string, failedLoginCount: number, lockedUntil: Date | null) {
    return tx.user.update({ where: { id }, data: { failedLoginCount, lockedUntil } });
  }

  loginSucceeded(tx: Tx, id: string) {
    return tx.user.update({ where: { id }, data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() } });
  }

  markEmailVerified(tx: Tx, id: string) {
    return tx.user.update({ where: { id }, data: { emailVerifiedAt: new Date() } });
  }

  setTouches(tx: Tx, id: string, firstTouchId: bigint | null, signupTouchId: bigint | null) {
    return tx.user.update({ where: { id }, data: { firstTouchId, signupTouchId } });
  }

  // ---- profile (S-01) ----
  async updateMe(ctx: RequestCtx, d: { fullName?: string; preferredLocale?: 'en' | 'bn'; bio?: string | null; headline?: string; avatarMediaId?: null; email?: string }) {
    const id = ctx.userId!;
    const before = await this.findById(id);
    // The unchanged address is accepted: older web versions send it with every save.
    if (ctx.role === 'STUDENT' && d.email !== undefined && d.email !== before?.email) throw new AppError('VALIDATION_FAILED', { fields: { email: 'NOT_ALLOWED' } });
    if (d.email && (await this.emailTaken(d.email, id))) throw new AppError('EMAIL_TAKEN');
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const u = await tx.user.update({ where: { id }, data: { fullName: d.fullName, preferredLocale: d.preferredLocale, bio: d.bio, headline: d.headline === undefined ? undefined : d.headline || null, email: d.email?.trim(), ...(d.avatarMediaId === null && { avatarMediaId: null }) } });
        // The trigger cleared email_verified_at if the address changed: send a new link (V-05).
        if (before?.emailVerifiedAt && !u.emailVerifiedAt)
          await enqueue(tx, { eventType: 'EMAIL_VERIFICATION_REQUESTED', aggregateType: 'user', aggregateId: id });
      },
      { action: 'PROFILE_UPDATED' },
    );
    return this.authUser(id);
  }

  // ---- admin (A-01, A-02) ----
  /** W3-04 teachers, W3-35 admins: temporary password, and a copy of the role's permission template. */
  async createStaff(ctx: RequestCtx, role: 'TEACHER' | 'PLATFORM_ADMIN', d: { email: string; fullName: string; bio?: string; headline?: string; sendWelcome: boolean }, passwordHash: string) {
    if (await this.emailTaken(d.email)) throw new AppError('EMAIL_TAKEN');
    const expiresAt = new Date(Date.now() + TEMP_PASSWORD_HOURS * 3600_000);
    const u = await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const user = await tx.user.create({
          data: {
            email: d.email.trim(), fullName: d.fullName, preferredLocale: 'en', bio: d.bio, headline: d.headline || null, role, passwordHash, mustChangePassword: true, tempPasswordExpiresAt: expiresAt, createdById: ctx.userId,
            ...(await this.perms.initial(tx, role === 'TEACHER' ? 'TEACHER' : 'ADMIN')),
          },
        });
        if (d.sendWelcome) await enqueue(tx, { eventType: role === 'TEACHER' ? 'TEACHER_CREATED' : 'ADMIN_CREATED', aggregateType: 'user', aggregateId: user.id, payload: { expiresInHours: TEMP_PASSWORD_HOURS } });
        return user;
      },
      { action: role === 'TEACHER' ? 'TEACHER_CREATED' : 'ADMIN_CREATED' },
    );
    return this.adminView(u.id);
  }

  /** W3-35: Super Admins first, then Admins. */
  async admins() {
    const rows = await this.prisma.db.user.findMany({ where: { role: 'PLATFORM_ADMIN' }, orderBy: [{ isSuperAdmin: 'desc' }, { fullName: 'asc' }] });
    return rows.map((u) => ({ ...this.row(u), isSuperAdmin: u.isSuperAdmin, permissions: this.perms.keysFor(u).length }));
  }

  /**
   * Hierarchy (Super Admin → Admin → teachers → students): nobody changes a Super Admin here, and only a
   * Super Admin changes another Admin.
   */
  private async assertCanManage(ctx: RequestCtx, id: string) {
    const target = await this.require(id);
    if (target.role !== 'PLATFORM_ADMIN') return;
    const me = await this.findById(ctx.userId!);
    if (target.isSuperAdmin || !me?.isSuperAdmin) throw new AppError('PERMISSION_DENIED');
  }

  async setStatus(ctx: RequestCtx, id: string, status: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED', reason: string) {
    await this.assertCanManage(ctx, id);
    const action = { ACTIVE: 'USER_REACTIVATED', SUSPENDED: 'USER_SUSPENDED', DEACTIVATED: 'USER_DEACTIVATED' }[status];
    // DB: LAST_PLATFORM_ADMIN, STATUS_REASON_REQUIRED; suspension revokes every session (trigger).
    await withAudit(this.prisma.db, ctx, (tx) => tx.user.update({ where: { id }, data: { status, statusReason: status === 'ACTIVE' ? null : reason } }), { action, reason });
    return this.adminView(id);
  }

  /** Avatar: a READY image this user uploaded (no course) becomes their PUBLIC photo. */
  async setAvatar(ctx: RequestCtx, mediaId: string) {
    const m = await this.prisma.db.mediaAsset.findUnique({ where: { id: mediaId } });
    if (!m || m.courseId || m.createdById !== ctx.userId || m.kind !== 'IMAGE' || m.status !== 'READY') throw new AppError('NOT_FOUND');
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.mediaAsset.update({ where: { id: mediaId }, data: { visibility: 'PUBLIC' } });
        await tx.user.update({ where: { id: ctx.userId! }, data: { avatarMediaId: mediaId } });
      },
      { action: 'PROFILE_UPDATED' },
    );
    return this.authUser(ctx.userId!);
  }

  /** Admin reset: a new temporary password (shown once) or a reset email. */
  async adminReset(ctx: RequestCtx, id: string, mode: 'email' | 'temp', passwordHash?: string) {
    await this.assertCanManage(ctx, id);
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        if (mode === 'temp') await this.setPassword(tx, id, passwordHash!, { expiresAt: new Date(Date.now() + TEMP_PASSWORD_HOURS * 3600_000) });
        else await enqueue(tx, { eventType: 'PASSWORD_RESET_REQUESTED', aggregateType: 'user', aggregateId: id });
      },
      { action: 'ADMIN_PASSWORD_RESET' },
    );
  }

  async list(q: PageQuery & { role?: Role; status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED'; q?: string }): Promise<Page<ReturnType<UsersService['row']>>> {
    const where: Prisma.UserWhereInput = {
      role: q.role,
      status: q.status,
      ...(q.q && { OR: [{ emailNormalized: { contains: q.q.toLowerCase() } }, { fullName: { contains: q.q } }] }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.user.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(q) }),
      this.prisma.db.user.count({ where }),
    ]);
    return pageOf(rows.map((r) => this.row(r)), total, q);
  }

  async adminView(id: string) {
    const u = await this.require(id);
    const [signIns, roles] = await Promise.all([
      this.prisma.db.authEvent.findMany({ where: { userId: id }, orderBy: { id: 'desc' }, take: 20, select: { eventType: true, success: true, failureReason: true, ip: true, createdAt: true } }),
      this.authUser(id).then((a) => a.courseRoles),
    ]);
    return { ...this.row(u), isSuperAdmin: u.isSuperAdmin, bio: u.bio, headline: u.headline, avatarUrl: this.avatarUrl(u.avatarMediaId), statusReason: u.statusReason, mustChangePassword: u.mustChangePassword, tempPasswordExpiresAt: u.tempPasswordExpiresAt, lockedUntil: u.lockedUntil, courseRoles: roles, recentSignIns: signIns };
  }

  private row(u: { id: string; email: string; fullName: string; role: Role; status: string; preferredLocale: string; emailVerifiedAt: Date | null; lastLoginAt: Date | null; createdAt: Date }) {
    return { id: u.id, email: u.email, fullName: u.fullName, role: u.role, status: u.status, preferredLocale: u.preferredLocale, emailVerifiedAt: u.emailVerifiedAt, lastLoginAt: u.lastLoginAt, createdAt: u.createdAt };
  }

  private async require(id: string) {
    const u = await this.findById(id);
    if (!u) throw new AppError('NOT_FOUND');
    return u;
  }
}
