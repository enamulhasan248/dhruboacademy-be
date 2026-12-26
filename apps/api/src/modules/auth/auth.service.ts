import { Inject, Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { withAudit, withSystem, type Prisma } from '@shikhi/db';
import type { AuthTokens } from '@shikhi/shared';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { AnalyticsService } from '../analytics/analytics.service';
import { MarketingService } from '../marketing/marketing.service';
import { enqueue } from '../notifications/outbox';
import { SettingsService } from '../settings/settings.service';
import { UsersService } from '../users/users.service';
import { burnVerify, hashPassword, passwordProblem, verifyPassword } from './password';
import { randomToken, sha256 } from './tokens';

type Tx = Prisma.TransactionClient;
type Purpose = 'EMAIL_VERIFY' | 'PASSWORD_RESET';
type AuthEventType = Prisma.AuthEventCreateInput['eventType'];

export const TOKEN_TTL_MS: Record<Purpose, number> = { EMAIL_VERIFY: 24 * 3600_000, PASSWORD_RESET: 3600_000 };

export interface Issued {
  tokens: AuthTokens;
  refresh: { token: string; expiresAt: Date };
}

/** V-05, S-01, T-01: sessions, passwords, verification and reset (Arch §6 Authentication). */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UsersService,
    private readonly settings: SettingsService,
    private readonly analytics: AnalyticsService,
    private readonly marketing: MarketingService,
    private readonly jwt: JwtService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ---------------------------------------------------------------- register / verify
  async register(ctx: RequestCtx, d: { email: string; password: string; fullName: string; preferredLocale: 'en' | 'bn'; anonId?: string }): Promise<Issued> {
    this.checkPassword(d.password, d.email);
    if (await this.users.emailTaken(d.email)) throw new AppError('EMAIL_TAKEN');
    const passwordHash = await hashPassword(d.password);
    const user = await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const u = await this.users.createStudent(tx, { email: d.email, fullName: d.fullName, passwordHash, preferredLocale: d.preferredLocale }).catch((e) => {
          throw (e as { code?: string }).code === 'P2002' ? new AppError('EMAIL_TAKEN') : e;
        });
        if (d.anonId) {
          const t = await this.analytics.linkTouches(tx, d.anonId, u.id); // X-06
          if (t.first) await this.users.setTouches(tx, u.id, t.first, t.last);
        }
        await this.event(tx, ctx, 'SIGNUP', { userId: u.id, success: true });
        await this.marketing.remember(ctx, u.id);
        await enqueue(tx, { eventType: 'USER_REGISTERED', aggregateType: 'user', aggregateId: u.id });
        return u;
      },
      { action: 'USER_REGISTERED' },
    );
    return this.startSession(ctx, user.id, 'LOGIN_SUCCESS');
  }

  async verifyEmail(ctx: RequestCtx, token: string) {
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        const t = await this.consume(tx, token, 'EMAIL_VERIFY');
        const u = await tx.user.findUniqueOrThrow({ where: { id: t.userId } });
        if (u.emailNormalized !== t.target.toLowerCase()) throw new AppError('TOKEN_EXPIRED'); // address changed since
        if (!u.emailVerifiedAt) await this.users.markEmailVerified(tx, u.id);
        await this.event(tx, ctx, 'EMAIL_VERIFIED', { userId: u.id, success: true });
      },
      { action: 'EMAIL_VERIFIED' },
    );
    return { verified: true };
  }

  async resendVerification(ctx: RequestCtx) {
    const u = await this.users.findById(ctx.userId!);
    if (!u || u.emailVerifiedAt) return;
    await withAudit(this.prisma.db, ctx, (tx) => enqueue(tx, { eventType: 'EMAIL_VERIFICATION_REQUESTED', aggregateType: 'user', aggregateId: u.id }));
  }

  // ---------------------------------------------------------------- login / refresh / logout
  async login(ctx: RequestCtx, email: string, password: string): Promise<Issued> {
    const u = await this.users.findByEmail(email);
    if (!u) {
      await burnVerify(password);
      await this.write(ctx, (tx) => this.event(tx, ctx, 'LOGIN_FAILED', { email, success: false, reason: 'UNKNOWN_EMAIL' }));
      throw new AppError('INVALID_CREDENTIALS');
    }
    if (u.lockedUntil && u.lockedUntil > new Date()) {
      await this.write(ctx, (tx) => this.event(tx, ctx, 'LOGIN_FAILED', { userId: u.id, email, success: false, reason: 'LOCKED' }));
      throw new AppError('ACCOUNT_LOCKED', { lockedUntil: u.lockedUntil.toISOString() });
    }
    if (!(await verifyPassword(u.passwordHash, password))) {
      const max = await this.settings.number('max_login_failures', 5);
      const minutes = await this.settings.number('lockout_minutes', 15);
      const count = u.failedLoginCount + 1;
      const lockedUntil = count >= max ? new Date(Date.now() + minutes * 60_000) : null;
      await this.write(ctx, async (tx) => {
        await this.users.loginFailed(tx, u.id, lockedUntil ? 0 : count, lockedUntil);
        await this.event(tx, ctx, lockedUntil ? 'LOCKED_OUT' : 'LOGIN_FAILED', { userId: u.id, email, success: false, reason: 'BAD_PASSWORD' });
      });
      if (lockedUntil) throw new AppError('ACCOUNT_LOCKED', { lockedUntil: lockedUntil.toISOString() });
      throw new AppError('INVALID_CREDENTIALS');
    }
    // Only after a correct password, so these never confirm that an account exists.
    if (u.status !== 'ACTIVE') {
      await this.write(ctx, (tx) => this.event(tx, ctx, 'LOGIN_FAILED', { userId: u.id, email, success: false, reason: u.status }));
      throw new AppError('ACCOUNT_SUSPENDED');
    }
    if (u.mustChangePassword && u.tempPasswordExpiresAt && u.tempPasswordExpiresAt < new Date()) {
      await this.write(ctx, (tx) => this.event(tx, ctx, 'LOGIN_FAILED', { userId: u.id, email, success: false, reason: 'TEMP_PASSWORD_EXPIRED' }));
      throw new AppError('TEMP_PASSWORD_EXPIRED');
    }
    return this.startSession(ctx, u.id, 'LOGIN_SUCCESS', (tx) => this.users.loginSucceeded(tx, u.id));
  }

  /** Rotation in one family; a rotated token presented again (outside the grace window) revokes the family. */
  async refresh(ctx: RequestCtx, token: string | undefined): Promise<Issued> {
    if (!token) throw new AppError('SESSION_REVOKED');
    const s = await this.prisma.db.authSession.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
    if (!s) throw new AppError('SESSION_REVOKED');
    const now = new Date();
    if (s.revokedAt) {
      const benignRace = s.revokeReason === 'ROTATED' && now.getTime() - s.revokedAt.getTime() < this.env.REFRESH_REUSE_GRACE_MS;
      if (!benignRace) {
        if (s.revokeReason === 'ROTATED')
          await this.write({ ...ctx, userId: s.userId }, async (tx) => {
            await tx.authSession.updateMany({ where: { familyId: s.familyId, revokedAt: null }, data: { revokedAt: now, revokeReason: 'REUSE_DETECTED' } });
            await this.event(tx, ctx, 'TOKEN_REUSE_DETECTED', { userId: s.userId, success: false, sessionId: s.id });
          });
        throw new AppError('SESSION_REVOKED');
      }
    }
    if (s.expiresAt <= now) throw new AppError('SESSION_EXPIRED');
    if (s.user.status !== 'ACTIVE') throw new AppError('SESSION_REVOKED');
    return this.startSession({ ...ctx, userId: s.userId, role: s.user.role }, s.userId, 'TOKEN_REFRESHED', async (tx) => {
      if (!s.revokedAt) await tx.authSession.update({ where: { id: s.id }, data: { revokedAt: now, revokeReason: 'ROTATED', lastUsedAt: now } });
    }, { familyId: s.familyId, rotatedFromId: s.id });
  }

  async logout(ctx: RequestCtx, token: string | undefined) {
    if (!token) return;
    const s = await this.prisma.db.authSession.findUnique({ where: { tokenHash: sha256(token) } });
    if (!s || s.revokedAt) return;
    await this.write({ ...ctx, userId: s.userId }, async (tx) => {
      await tx.authSession.update({ where: { id: s.id }, data: { revokedAt: new Date(), revokeReason: 'LOGOUT' } });
      await this.event(tx, ctx, 'LOGOUT', { userId: s.userId, success: true, sessionId: s.id });
    });
  }

  // ---------------------------------------------------------------- passwords
  async forgot(ctx: RequestCtx, email: string) {
    const u = await this.users.findByEmail(email);
    await this.write(ctx, async (tx) => {
      await this.event(tx, ctx, 'PASSWORD_RESET_REQUESTED', { userId: u?.id, email, success: !!u });
      if (u && u.status === 'ACTIVE') await enqueue(tx, { eventType: 'PASSWORD_RESET_REQUESTED', aggregateType: 'user', aggregateId: u.id });
    });
  }

  async reset(ctx: RequestCtx, token: string, password: string) {
    const t = await this.prisma.db.verificationToken.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
    this.checkPassword(password, t?.user.email);
    const passwordHash = await hashPassword(password);
    await withAudit(
      this.prisma.db,
      { ...ctx, userId: t?.userId ?? null },
      async (tx) => {
        const v = await this.consume(tx, token, 'PASSWORD_RESET');
        await this.users.setPassword(tx, v.userId, passwordHash); // DB revokes sessions + other reset links
        await this.event(tx, ctx, 'PASSWORD_RESET_COMPLETED', { userId: v.userId, success: true });
      },
      { action: 'PASSWORD_RESET' },
    );
  }

  async changePassword(ctx: RequestCtx, current: string, next: string): Promise<Issued> {
    const u = await this.users.findById(ctx.userId!);
    if (!u || !(await verifyPassword(u.passwordHash, current))) throw new AppError('INVALID_CREDENTIALS');
    this.checkPassword(next, u.email, 'newPassword');
    if (current === next) throw new AppError('VALIDATION_FAILED', { fields: { newPassword: 'INVALID' } });
    const passwordHash = await hashPassword(next);
    // The password update revokes every session (trigger); the new one is created after it.
    return this.startSession(ctx, u.id, 'PASSWORD_CHANGED', (tx) => this.users.setPassword(tx, u.id, passwordHash));
  }

  // ---------------------------------------------------------------- tokens for emails (worker)
  /** New single-use link token; any live one for the same purpose is invalidated first (DB: one live token). */
  issueToken(userId: string, purpose: Purpose, target: string) {
    const token = randomToken();
    return withSystem(this.prisma.db, `email-${purpose.toLowerCase()}`, async (tx) => {
      await tx.verificationToken.updateMany({ where: { userId, purpose, consumedAt: null, invalidatedAt: null }, data: { invalidatedAt: new Date() } });
      await tx.verificationToken.create({ data: { userId, purpose, channel: 'EMAIL', target, tokenHash: sha256(token), expiresAt: new Date(Date.now() + TOKEN_TTL_MS[purpose]) } });
      return token;
    });
  }

  // ---------------------------------------------------------------- helpers
  private checkPassword(pw: string, email?: string, field = 'password') {
    const problem = passwordProblem(pw, email);
    if (problem) throw new AppError('VALIDATION_FAILED', { fields: { [field]: problem } });
  }

  private async consume(tx: Tx, token: string, purpose: Purpose) {
    const t = await tx.verificationToken.findUnique({ where: { tokenHash: sha256(token) } });
    // Unknown links read as expired (W1-10); the DB re-checks expiry, use and lock on update.
    if (!t || t.purpose !== purpose) throw new AppError('TOKEN_EXPIRED');
    if (t.consumedAt || t.invalidatedAt) throw new AppError('TOKEN_ALREADY_USED');
    if (t.expiresAt <= new Date()) throw new AppError('TOKEN_EXPIRED');
    await tx.verificationToken.update({ where: { id: t.id }, data: { consumedAt: new Date() } });
    return t;
  }

  private async startSession(
    ctx: RequestCtx,
    userId: string,
    eventType: AuthEventType,
    before?: (tx: Tx) => Promise<unknown>,
    family?: { familyId: string; rotatedFromId: string },
  ): Promise<Issued> {
    const token = randomToken();
    const expiresAt = new Date(Date.now() + this.env.REFRESH_TTL_DAYS * 86400_000);
    const session = await this.write({ ...ctx, userId }, async (tx) => {
      await before?.(tx);
      const s = await tx.authSession.create({
        data: { userId, familyId: family?.familyId ?? randomUUID(), rotatedFromId: family?.rotatedFromId, tokenHash: sha256(token), ip: ctx.ip, userAgent: ctx.userAgent, expiresAt },
      });
      await this.event(tx, ctx, eventType, { userId, success: true, sessionId: s.id });
      return s;
    });
    const user = await this.users.authUser(userId);
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role, sid: session.id });
    return { tokens: { accessToken, user }, refresh: { token, expiresAt } };
  }

  private write<T>(ctx: RequestCtx, fn: (tx: Tx) => Promise<T>) {
    return withAudit(this.prisma.db, ctx, fn);
  }

  private event(tx: Tx, ctx: RequestCtx, eventType: AuthEventType, e: { userId?: string; email?: string; success: boolean; reason?: string; sessionId?: string }) {
    return tx.authEvent.create({
      data: { eventType, userId: e.userId, emailAttempted: e.email?.slice(0, 254), success: e.success, failureReason: e.reason, sessionId: e.sessionId, ip: ctx.ip, userAgent: ctx.userAgent?.slice(0, 500) },
    });
  }
}
