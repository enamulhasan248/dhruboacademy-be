import { bearer, createCourse, createTestApp, createUser, expectMatrix, personas, refreshCookie, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let adminToken: string;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  adminToken = p.token('PLATFORM_ADMIN')!;
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const admin = (method: 'get' | 'post', path: string) => t.http()[method](`/api/v1/admin${path}`).set(bearer(adminToken));

describe('GET/PATCH /me (S-01)', () => {
  it('returns the AuthUser shape with course roles', async () => {
    const r = await t.http().get('/api/v1/me').set(bearer(p.token('COURSE_ADMIN')!));
    expect(r.body).toMatchObject({ id: p.users.COURSE_ADMIN.id, role: 'TEACHER', courseRoles: [{ courseId: p.course.id, role: 'COURSE_ADMIN' }] });
    const teacher = await t.http().get('/api/v1/me').set(bearer(p.token('COURSE_TEACHER')!));
    expect(teacher.body.courseRoles).toEqual([{ courseId: p.course.id, role: 'TEACHER' }]);
    expect((await t.http().get('/api/v1/me')).status).toBe(401);
  });

  it('edits the profile; an email change clears verification and queues a new link', async () => {
    const u = await createUser(t.prisma, 'TEACHER');
    const r = await t.http().patch('/api/v1/me').set(bearer(t.tokenFor(u))).send({ fullName: 'নতুন নাম', preferredLocale: 'en', email: `new-${u.email}` });
    expect(r.body).toMatchObject({ fullName: 'নতুন নাম', preferredLocale: 'en', email: `new-${u.email}`, emailVerifiedAt: null });
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: u.id, eventType: 'EMAIL_VERIFICATION_REQUESTED' } })).toBe(1);
    const other = await createUser(t.prisma, 'TEACHER');
    expect((await t.http().patch('/api/v1/me').set(bearer(t.tokenFor(other))).send({ email: `NEW-${u.email.toUpperCase()}` })).body.code).toBe('EMAIL_TAKEN');
    expect((await t.http().patch('/api/v1/me').set(bearer(t.tokenFor(other))).send({ role: 'PLATFORM_ADMIN' })).status).toBe(422);
  });

  it('a student cannot change their email or phone; the rest of the profile still saves', async () => {
    const u = await createUser(t.prisma, 'STUDENT');
    const patch = (body: object) => t.http().patch('/api/v1/me').set(bearer(t.tokenFor(u))).send(body);
    const email = await patch({ fullName: 'Hacked', email: `new-${u.email}` });
    expect(email.status).toBe(422);
    expect(email.body.details.fields.email).toBe('NOT_ALLOWED');
    expect((await patch({ phone: '+8801700000000' })).status).toBe(422);
    expect(await t.prisma.user.findUniqueOrThrow({ where: { id: u.id } })).toMatchObject({ email: u.email, phone: null, fullName: u.fullName, emailVerifiedAt: expect.any(Date) });
    // Web versions before this rule send the unchanged email with every save.
    expect((await patch({ fullName: 'New Name', email: u.email })).body).toMatchObject({ fullName: 'New Name', email: u.email });
  });
});

describe('admin users (A-01, A-02)', () => {
  it('role × route matrix: only platform admins, others see 404', async () => {
    const id = p.users.STUDENT.id;
    const only = { anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 404, COURSE_ADMIN: 404 };
    await expectMatrix(t, p.token, 'get', '/api/v1/admin/users', { ...only, PLATFORM_ADMIN: 200 });
    await expectMatrix(t, p.token, 'get', `/api/v1/admin/users/${id}`, { ...only, PLATFORM_ADMIN: 200 });
    await expectMatrix(t, p.token, 'post', `/api/v1/admin/users/${id}/reset-password`, { ...only, PLATFORM_ADMIN: 200 }, { mode: 'email' });
    await expectMatrix(t, p.token, 'post', '/api/v1/admin/teachers', { ...only, PLATFORM_ADMIN: 422 }, {});
  });

  it('creates a teacher with a one-time temporary password (T-01)', async () => {
    const e = `teacher-${Date.now()}@test.bd`;
    const r = await admin('post', '/teachers').send({ email: e, fullName: 'Tanvir Hasan', sendWelcome: true });
    expect(r.status).toBe(201);
    expect(r.body.user).toMatchObject({ email: e, role: 'TEACHER', mustChangePassword: true });
    expect(r.body.tempPassword).toHaveLength(14);
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: r.body.user.id, eventType: 'TEACHER_CREATED' } })).toBe(1);
    const login = await t.http().post('/api/v1/auth/login').send({ email: e, password: r.body.tempPassword });
    expect(login.body.user.mustChangePassword).toBe(true);
    const expires = new Date(login.body.user.tempPasswordExpiresAt).getTime() - Date.now();
    expect(expires).toBeGreaterThan(71 * 3600_000);
    expect((await admin('post', '/teachers').send({ email: e.toUpperCase(), fullName: 'x', preferredLocale: 'en', sendWelcome: false })).body.code).toBe('EMAIL_TAKEN');
  });

  it('suspend revokes sessions and blocks login; reactivate restores; a reason is required', async () => {
    const e = `s-${Date.now()}@test.bd`;
    const reg = await t.http().post('/api/v1/auth/register').send({ email: e, password: 'correct horse battery', fullName: 'S', preferredLocale: 'en' });
    const id = reg.body.user.id;
    const cookie = refreshCookie(reg)!.value;
    expect((await admin('post', `/users/${id}/suspend`).send({})).body.details.fields.reason).toBe('REQUIRED');
    const s = await admin('post', `/users/${id}/suspend`).send({ reason: 'chargeback' });
    expect(s.body).toMatchObject({ status: 'SUSPENDED', statusReason: 'chargeback' });
    const r = await t.http().post('/api/v1/auth/refresh').set('x-requested-with', 'shikhi-web').set('cookie', `shikhi_rt=${encodeURIComponent(cookie)}`).send({});
    expect(r.body.code).toBe('SESSION_REVOKED');
    expect((await t.http().post('/api/v1/auth/login').send({ email: e, password: 'correct horse battery' })).body.code).toBe('ACCOUNT_SUSPENDED');
    expect((await admin('post', `/users/${id}/reactivate`).send({ reason: 'resolved' })).body).toMatchObject({ status: 'ACTIVE', statusReason: null });
    expect((await t.http().post('/api/v1/auth/login').send({ email: e, password: 'correct horse battery' })).status).toBe(200);
  });

  it('reset password: temp password (shown once) or a reset email', async () => {
    const u = await createUser(t.prisma, 'STUDENT');
    const temp = await admin('post', `/users/${u.id}/reset-password`).send({ mode: 'temp' });
    expect(temp.body.tempPassword).toHaveLength(14);
    const l = await t.http().post('/api/v1/auth/login').send({ email: u.email, password: temp.body.tempPassword });
    expect(l.body.user.mustChangePassword).toBe(true);
    await admin('post', `/users/${u.id}/reset-password`).send({ mode: 'email' }).expect(200);
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: u.id, eventType: 'PASSWORD_RESET_REQUESTED' } })).toBe(1);
  });

  it('lists with filters and paging; unknown or malformed ids are 404', async () => {
    await createCourse(t.prisma, p.users.TEACHER.id);
    const r = await admin('get', `/users?role=TEACHER&q=${encodeURIComponent(p.users.TEACHER.email)}&pageSize=5`);
    expect(r.body).toMatchObject({ page: 1, pageSize: 5, total: 1, items: [{ id: p.users.TEACHER.id, role: 'TEACHER' }] });
    expect((await admin('get', '/users?pageSize=500')).status).toBe(422);
    expect((await admin('get', '/users/00000000-0000-7000-8000-000000000000')).status).toBe(404);
    expect((await admin('get', '/users/not-a-uuid')).status).toBe(404);
    const detail = await admin('get', `/users/${p.users.TEACHER.id}`);
    expect(detail.body.courseRoles).toHaveLength(1);
  });
});
