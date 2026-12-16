import { withSystem } from '@shikhi/db';
import { randomUUID } from 'node:crypto';
import { AuthService } from '../src/modules/auth/auth.service';
import { hashPassword } from '../src/modules/auth/password';
import { sha256 } from '../src/modules/auth/tokens';
import { bearer, createTestApp, createUser, refreshCookie, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const PW = 'correct horse battery';
const email = () => `user-${randomUUID().slice(0, 8)}@test.bd`;
const register = (body: Record<string, unknown>) => t.http().post('/api/v1/auth/register').send({ password: PW, fullName: 'Ayesha Rahman', preferredLocale: 'bn', ...body });
const login = (e: string, password = PW) => t.http().post('/api/v1/auth/login').send({ email: e, password });
const refresh = (cookie?: string, csrf = true) => {
  const r = t.http().post('/api/v1/auth/refresh');
  if (csrf) r.set('x-requested-with', 'shikhi-web');
  if (cookie) r.set('cookie', `shikhi_rt=${encodeURIComponent(cookie)}`);
  return r.send({});
};
const userWithPassword = async (extra: Record<string, unknown> = {}) => createUser(t.prisma, 'STUDENT', { passwordHash: await hashPassword(PW), ...extra });

describe('register (V-05)', () => {
  it('creates a student, sets the refresh cookie and queues the verification email', async () => {
    const e = email();
    const r = await register({ email: `  ${e.toUpperCase()} ` });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ email: e.toUpperCase(), role: 'STUDENT', status: 'ACTIVE', preferredLocale: 'bn', emailVerifiedAt: null, courseRoles: [] });
    expect(r.body.accessToken).toEqual(expect.any(String));
    const c = refreshCookie(r)!;
    expect(c.header).toMatch(/HttpOnly/);
    expect(c.header).toMatch(/Path=\/api\/v1\/auth/);
    expect(c.header).toMatch(/SameSite=Lax/);
    expect(c.header).toMatch(/Secure/);
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: r.body.user.id } });
    expect(u.passwordHash).toMatch(/^\$argon2id\$/);
    const session = await t.prisma.authSession.findFirstOrThrow({ where: { userId: u.id } });
    expect(session.tokenHash).toBe(sha256(c.value)); // only the hash is stored
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: u.id, eventType: 'USER_REGISTERED' } })).toBe(1);
    expect(await t.prisma.authEvent.count({ where: { userId: u.id, eventType: 'SIGNUP' } })).toBe(1);
  });

  it('refuses taken emails (any case), weak passwords and unknown fields', async () => {
    const e = email();
    expect((await register({ email: e })).status).toBe(201);
    expect((await register({ email: e.toUpperCase() })).body.code).toBe('EMAIL_TAKEN');
    expect((await register({ email: email(), password: 'password123' })).body).toMatchObject({ code: 'VALIDATION_FAILED', details: { fields: { password: 'TOO_COMMON' } } });
    expect((await register({ email: email(), password: 'short' })).body.details.fields.password).toBe('TOO_SHORT');
    expect((await register({ email: email(), role: 'PLATFORM_ADMIN' })).body.details.fields.role).toBe('NOT_ALLOWED');
  });

  it('links anonymous touches: first_touch_id and signup_touch_id (X-06)', async () => {
    const anonId = randomUUID();
    await t.http().post('/api/v1/analytics/touch').send({ anonId, utmSource: 'facebook', utmCampaign: 'launch', landingPath: '/bn' }).expect(204);
    await t.http().post('/api/v1/analytics/touch').send({ anonId, referrer: 'https://www.google.com/', landingPath: '/bn/courses' }).expect(204);
    const r = await register({ email: email(), anonId });
    const u = await t.prisma.user.findUniqueOrThrow({ where: { id: r.body.user.id } });
    const touches = await t.prisma.attributionTouch.findMany({ where: { anonymousId: anonId }, orderBy: { id: 'asc' } });
    expect(touches.map((x) => x.userId)).toEqual([u.id, u.id]);
    expect(u.firstTouchId).toBe(touches[0].id);
    expect(u.signupTouchId).toBe(touches[1].id);
    expect(touches.map((x) => x.channel)).toEqual(['FACEBOOK', 'ORGANIC_SEARCH']);
  });
});

describe('verify email', () => {
  it('consumes the link once; unknown links read as expired', async () => {
    const u = await userWithPassword({ emailVerifiedAt: null });
    const token = await t.app.get(AuthService).issueToken(u.id, 'EMAIL_VERIFY', u.emailNormalized);
    expect((await t.http().post('/api/v1/auth/verify-email').send({ token })).body).toEqual({ verified: true });
    expect((await t.prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerifiedAt).not.toBeNull();
    expect((await t.http().post('/api/v1/auth/verify-email').send({ token })).body.code).toBe('TOKEN_ALREADY_USED');
    expect((await t.http().post('/api/v1/auth/verify-email').send({ token: 'nope' })).body.code).toBe('TOKEN_EXPIRED');
  });

  it('a newer link replaces the older one; resend needs a session', async () => {
    const u = await userWithPassword({ emailVerifiedAt: null });
    const auth = t.app.get(AuthService);
    const old = await auth.issueToken(u.id, 'EMAIL_VERIFY', u.emailNormalized);
    await auth.issueToken(u.id, 'EMAIL_VERIFY', u.emailNormalized);
    expect((await t.http().post('/api/v1/auth/verify-email').send({ token: old })).body.code).toBe('TOKEN_ALREADY_USED');
    expect((await t.http().post('/api/v1/auth/resend-verification')).status).toBe(401);
    await t.http().post('/api/v1/auth/resend-verification').set(bearer(t.tokenFor(u))).expect(204);
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: u.id, eventType: 'EMAIL_VERIFICATION_REQUESTED' } })).toBe(1);
  });
});

describe('login + lockout (S-01)', () => {
  it('logs in with any email case; wrong password and unknown email look the same', async () => {
    const u = await userWithPassword();
    const ok = await login(u.email.toUpperCase());
    expect(ok.status).toBe(200);
    expect(ok.body.user.id).toBe(u.id);
    expect(refreshCookie(ok)).toBeDefined();
    expect((await login(u.email, 'wrong password!')).body.code).toBe('INVALID_CREDENTIALS');
    expect((await login(email())).body.code).toBe('INVALID_CREDENTIALS');
  });

  it('5 failures lock for 15 min, even for the right password; auth_events logged', async () => {
    const u = await userWithPassword();
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await login(u.email, 'wrong password!')).body.code);
    expect(codes).toEqual(['INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'INVALID_CREDENTIALS', 'ACCOUNT_LOCKED']);
    const locked = await login(u.email);
    expect(locked.status).toBe(423);
    const until = new Date(locked.body.details.lockedUntil).getTime();
    expect(until - Date.now()).toBeGreaterThan(14 * 60_000);
    expect(await t.prisma.authEvent.count({ where: { userId: u.id, eventType: 'LOCKED_OUT' } })).toBe(1);
  });

  it('suspended → ACCOUNT_SUSPENDED only after a correct password; expired temp password refused', async () => {
    const s = await userWithPassword({ status: 'SUSPENDED', statusReason: 'test' });
    expect((await login(s.email, 'wrong password!')).body.code).toBe('INVALID_CREDENTIALS');
    expect((await login(s.email)).body.code).toBe('ACCOUNT_SUSPENDED');
    const tp = await createUser(t.prisma, 'TEACHER', { passwordHash: await hashPassword(PW), mustChangePassword: true, tempPasswordExpiresAt: new Date(Date.now() + 1000) });
    await withSystem(t.prisma, 'test', (tx) => tx.$executeRaw`UPDATE users SET temp_password_expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE id = ${tp.id}`);
    expect((await login(tp.email)).body.code).toBe('TEMP_PASSWORD_EXPIRED');
  });

  it('unverified students can log in (Brief Q5)', async () => {
    const u = await userWithPassword({ emailVerifiedAt: null });
    expect((await login(u.email)).status).toBe(200);
  });
});

describe('refresh rotation + reuse detection', () => {
  it('needs the CSRF header and a cookie', async () => {
    expect((await refresh(undefined, false)).body.code).toBe('UNAUTHORIZED');
    expect((await refresh()).body.code).toBe('SESSION_REVOKED');
  });

  it('rotates; within the grace window an old token is a benign two-tab race', async () => {
    const u = await userWithPassword();
    const first = refreshCookie(await login(u.email))!.value;
    const r1 = await refresh(first);
    expect(r1.status).toBe(200);
    expect(r1.body).toEqual({ accessToken: expect.any(String) });
    const second = refreshCookie(r1)!.value;
    expect(second).not.toBe(first);
    expect((await refresh(first)).status).toBe(200);
    expect((await refresh(second)).status).toBe(200);
  });

  it('a rotated token replayed after the grace window revokes the whole family', async () => {
    process.env.REFRESH_REUSE_GRACE_MS = '0';
    const strict = await createTestApp();
    delete process.env.REFRESH_REUSE_GRACE_MS;
    try {
      const r = (cookie: string) => strict.http().post('/api/v1/auth/refresh').set('x-requested-with', 'shikhi-web').set('cookie', `shikhi_rt=${encodeURIComponent(cookie)}`).send({});
      const u = await userWithPassword();
      const first = refreshCookie(await login(u.email))!.value;
      const second = refreshCookie(await r(first))!.value;
      const stolen = await r(first);
      expect(stolen.body.code).toBe('SESSION_REVOKED');
      expect(refreshCookie(stolen)?.value ?? '').toBe(''); // cookie cleared
      expect((await r(second)).body.code).toBe('SESSION_REVOKED');
      expect(await t.prisma.authEvent.count({ where: { userId: u.id, eventType: 'TOKEN_REUSE_DETECTED' } })).toBe(1);
      expect(await t.prisma.authSession.count({ where: { userId: u.id, revokeReason: 'REUSE_DETECTED' } })).toBe(1);
    } finally {
      await strict.close();
    }
  });

  it('logout revokes the session', async () => {
    const u = await userWithPassword();
    const c = refreshCookie(await login(u.email))!.value;
    await t.http().post('/api/v1/auth/logout').set('cookie', `shikhi_rt=${encodeURIComponent(c)}`).expect(204);
    expect((await refresh(c)).body.code).toBe('SESSION_REVOKED');
    await t.http().post('/api/v1/auth/logout').expect(204); // no cookie: still fine
  });
});

describe('forgot / reset / change password', () => {
  it('forgot always answers 204 and queues only for real accounts', async () => {
    const u = await userWithPassword();
    await t.http().post('/api/v1/auth/forgot').send({ email: email() }).expect(204);
    await t.http().post('/api/v1/auth/forgot').send({ email: u.email }).expect(204);
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: u.id, eventType: 'PASSWORD_RESET_REQUESTED' } })).toBe(1);
  });

  it('reset sets the password, revokes sessions and is single-use', async () => {
    const u = await userWithPassword();
    const c = refreshCookie(await login(u.email))!.value;
    const token = await t.app.get(AuthService).issueToken(u.id, 'PASSWORD_RESET', u.emailNormalized);
    expect((await t.http().post('/api/v1/auth/reset').send({ token, password: 'password123' })).body.details.fields.password).toBe('TOO_COMMON');
    await t.http().post('/api/v1/auth/reset').send({ token, password: 'a brand new secret' }).expect(204);
    expect((await refresh(c)).body.code).toBe('SESSION_REVOKED');
    expect((await login(u.email, 'a brand new secret')).status).toBe(200);
    expect((await t.http().post('/api/v1/auth/reset').send({ token, password: 'another new secret' })).body.code).toBe('TOKEN_ALREADY_USED');
  });

  it('change password needs the current one, clears must-change, revokes other sessions (T-01)', async () => {
    const u = await createUser(t.prisma, 'TEACHER', { passwordHash: await hashPassword(PW), mustChangePassword: true, tempPasswordExpiresAt: new Date(Date.now() + 3600_000) });
    const l = await login(u.email);
    expect(l.body.user.mustChangePassword).toBe(true);
    const old = refreshCookie(l)!.value;
    const at = l.body.accessToken;
    const change = (currentPassword: string, newPassword: string) => t.http().post('/api/v1/auth/change-password').set(bearer(at)).send({ currentPassword, newPassword });
    expect((await change('wrong password!', 'a brand new secret')).body.code).toBe('INVALID_CREDENTIALS');
    expect((await change(PW, PW)).body.code).toBe('VALIDATION_FAILED');
    const ok = await change(PW, 'a brand new secret');
    expect(ok.status).toBe(200);
    expect(ok.body.user).toMatchObject({ mustChangePassword: false, tempPasswordExpiresAt: null });
    expect((await refresh(old)).body.code).toBe('SESSION_REVOKED');
    expect((await refresh(refreshCookie(ok)!.value)).status).toBe(200);
  });
});
