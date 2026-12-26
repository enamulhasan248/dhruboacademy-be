import { ModulesContainer } from '@nestjs/core';
import { PATH_METADATA } from '@nestjs/common/constants';
import { withSystem } from '@shikhi/db';
import { ALL_PERMISSIONS, type PermissionKey } from '@shikhi/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { COURSE_ROLE, PERM, ROLES, SUPER_ADMIN } from '../src/common/auth/decorators';
import { AuthEmails } from '../src/modules/auth/auth-emails';
import { PermissionsService } from '../src/modules/permissions/permissions.service';
import { bearer, createCourse, createTestApp, createUser, publishedCourse, resetRateLimits, type TestApp } from './helpers';

// W3-32…35 menu permissions: Super Admin → Admin → teachers. Enforced per request by PermissionGuard.
let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));
const api = (p: string) => `/api/v1${p}`;
const without = (area: 'admin' | 'studio', ...drop: PermissionKey[]) => ALL_PERMISSIONS[area].filter((k) => !drop.includes(k));
const superAdmin = () => createUser(t.prisma, 'PLATFORM_ADMIN', { isSuperAdmin: true, permissions: undefined });

it('every admin and studio route names its permission', () => {
  const missing: string[] = [];
  for (const mod of t.app.get(ModulesContainer).values())
    for (const { metatype } of mod.controllers.values()) {
      const cls = metatype as unknown as { prototype: Record<string, unknown>; name: string };
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const fn = cls.prototype[name];
        if (name === 'constructor' || typeof fn !== 'function' || Reflect.getMetadata(PATH_METADATA, fn) === undefined) continue;
        const meta = (k: string) => Reflect.getMetadata(k, fn) ?? Reflect.getMetadata(k, cls);
        const roles: string[] = meta(ROLES) ?? [];
        const staff = roles.includes('TEACHER') || roles.includes('PLATFORM_ADMIN') || !!meta(COURSE_ROLE);
        if (staff && !meta(PERM) && !meta(SUPER_ADMIN)) missing.push(`${cls.name}.${name}`);
      }
    }
  expect(missing).toEqual([]);
});

it('/me carries the permissions; the super admin has all of them', async () => {
  const teacher = await createUser(t.prisma, 'TEACHER', { permissions: ['studio.courses.view'] });
  expect((await t.http().get(api('/me')).set(bearer(t.tokenFor(teacher)))).body).toMatchObject({ isSuperAdmin: false, permissions: ['studio.courses.view'] });
  const sup = await superAdmin();
  const me = (await t.http().get(api('/me')).set(bearer(t.tokenFor(sup)))).body;
  expect(me.isSuperAdmin).toBe(true);
  expect(me.permissions).toEqual([...ALL_PERMISSIONS.admin, ...ALL_PERMISSIONS.studio]);
});

it('admins: a missing view hides the page (404), a missing action is refused (403); applies on the next request', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: without('admin', 'admin.users.suspend', 'admin.ledger.view') });
  const A = bearer(t.tokenFor(admin));
  const student = await createUser(t.prisma);
  expect((await t.http().get(api('/admin/ledger')).set(A)).status).toBe(404);
  const r = await t.http().post(api(`/admin/users/${student.id}/suspend`)).set(A).send({ reason: 'x' });
  expect(r.status).toBe(403);
  expect(r.body.code).toBe('PERMISSION_DENIED');
  expect((await t.http().get(api('/admin/users')).set(A)).status).toBe(200);
  // The Super Admin gives it back: the very next request passes.
  const S = bearer(t.tokenFor(await superAdmin()));
  await t.http().put(api(`/admin/permissions/people/${admin.id}`)).set(S).send({ keys: [...without('admin', 'admin.ledger.view'), 'admin.users.suspend'], reason: 'Support duty' }).expect(200);
  await t.http().post(api(`/admin/users/${student.id}/suspend`)).set(A).send({ reason: 'spam' }).expect(200);
  expect(await t.prisma.auditLog.count({ where: { tableName: 'users', rowId: admin.id, appAction: 'USER_PERMISSIONS_SAVED', reason: 'Support duty' } })).toBe(1);
});

it('teachers need both the permission and the course role', async () => {
  const teacher = await createUser(t.prisma, 'TEACHER', { permissions: without('studio', 'studio.content.delete', 'studio.earnings.view') });
  const T = bearer(t.tokenFor(teacher));
  const course = await createCourse(t.prisma, teacher.id);
  const node = (await t.http().post(api('/nodes')).set(T).send({ courseId: course.id, parentId: null, nodeType: 'CHAPTER', title: 'Ch', sortKey: 'a0' }).expect(201)).body;
  expect((await t.http().delete(api(`/nodes/${node.id}`)).set(T)).body.code).toBe('PERMISSION_DENIED');
  expect((await t.http().get(api('/studio/earnings')).set(T)).status).toBe(404);
  // Permission alone is not enough on someone else's course.
  const other = await createCourse(t.prisma, (await createUser(t.prisma, 'TEACHER')).id);
  expect((await t.http().get(api(`/courses/${other.id}/nodes`)).set(T)).status).toBe(404);
  // Price is its own permission on the same route.
  const full = bearer(t.tokenFor(await createUser(t.prisma, 'TEACHER', { permissions: without('studio', 'studio.pricing.setPrice') })));
  const c2 = await createCourse(t.prisma, (await t.prisma.user.findFirstOrThrow({ where: { id: (await t.http().get(api('/me')).set(full)).body.id } })).id);
  expect((await t.http().patch(api(`/courses/${c2.id}`)).set(full).send({ lockVersion: 0, price: 500 })).body.code).toBe('PERMISSION_DENIED');
  await t.http().patch(api(`/courses/${c2.id}`)).set(full).send({ lockVersion: 0, title: `Renamed ${Date.now()}` }).expect(200);
});

it('the Super Admin gets every studio permission; Admins none, except unpublish, price and history through the admin ones (D-056)', () => {
  const perms = t.app.get(PermissionsService);
  const open = (isSuperAdmin: boolean, keys: string[]) => ALL_PERMISSIONS.studio.filter((k) => perms.allows({ role: 'PLATFORM_ADMIN', isSuperAdmin, keys: new Set(keys) }, k));
  expect(open(true, [])).toEqual(ALL_PERMISSIONS.studio);
  expect(open(false, [...ALL_PERMISSIONS.admin, ...ALL_PERMISSIONS.studio])).toEqual(['studio.courses.unpublish', 'studio.pricing.setPrice', 'studio.history.view']);
  expect(open(false, without('admin', 'admin.courses.unpublish', 'admin.courses.setPrice', 'admin.courses.view'))).toEqual([]);
});

it('Admins cannot use the studio, even on a course they created; their course actions still work; the Super Admin can do everything (D-056)', async () => {
  const { course, text, quizId, pdf } = await publishedCourse(t, await createUser(t.prisma, 'TEACHER'));
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  const own = await createCourse(t.prisma, admin.id);
  for (const p of ['/studio/courses', '/studio/earnings', `/studio/courses/${own.id}`, `/courses/${own.id}/nodes`, `/courses/${course.id}/nodes`, `/courses/${course.id}/media`, `/studio/quizzes/${quizId}`])
    expect([p, (await t.http().get(api(p)).set(A)).status]).toEqual([p, 404]);
  const writes = [
    t.http().post(api('/courses')).send({ title: 'x' }),
    t.http().patch(api(`/courses/${course.id}`)).send({ lockVersion: 0, title: 'x' }),
    t.http().patch(api(`/courses/${course.id}`)).send({ lockVersion: 0, price: 500, title: 'x' }),
    t.http().post(api('/nodes')).send({ courseId: own.id, nodeType: 'CHAPTER', title: 'x', sortKey: 'a0' }),
    t.http().post(api(`/nodes/${text.id}/draft`)).send({ title: 'x', contentKind: 'TEXT' }),
    t.http().post(api(`/nodes/${text.id}/unpublish`)),
    t.http().delete(api(`/nodes/${text.id}`)),
    t.http().patch(api(`/quizzes/${quizId}`)).send({ lockVersion: 0 }),
    t.http().delete(api(`/media/${pdf.id}`)),
    t.http().delete(api(`/courses/${course.id}`)).send({ reason: 'x' }),
  ];
  for (const w of writes) expect((await w.set(A)).body.code).toBe('PERMISSION_DENIED');
  // What the admin course page uses.
  for (const p of [`/admin/courses/${course.id}`, `/courses/${course.id}/history`, '/studio/teachers']) await t.http().get(api(p)).set(A).expect(200);
  // A course an admin owns goes to any teacher, so it is never stuck.
  await t.http().put(api(`/admin/courses/${own.id}/admin`)).set(A).send({ userId: (await createUser(t.prisma, 'TEACHER')).id, reason: 'handover' }).expect(200);
  const limited = bearer(t.tokenFor(await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: without('admin', 'admin.courses.unpublish', 'admin.courses.changeAdmin', 'admin.deleted.restore') })));
  expect((await t.http().post(api(`/courses/${course.id}/unpublish`)).set(limited).send({})).body.code).toBe('PERMISSION_DENIED');
  expect((await t.http().get(api('/studio/teachers')).set(limited)).body.code).toBe('PERMISSION_DENIED');
  expect((await t.http().post(api(`/admin/nodes/${text.id}/restore`)).set(limited).send({ reason: 'x' })).body.code).toBe('PERMISSION_DENIED');
  const S = bearer(t.tokenFor(await superAdmin()));
  for (const p of ['/studio/courses', '/studio/earnings', `/studio/courses/${course.id}`, `/courses/${course.id}/nodes`, `/courses/${course.id}/media`, `/studio/quizzes/${quizId}`]) await t.http().get(api(p)).set(S).expect(200);
  await t.http().post(api('/nodes')).set(S).send({ courseId: course.id, parentId: null, nodeType: 'CHAPTER', title: 'By the Super Admin', sortKey: 'b0' }).expect(201);
  await t.http().post(api(`/nodes/${text.id}/unpublish`)).set(S).expect(200);
  await t.http().post(api(`/courses/${course.id}/unpublish`)).set(S).send({ reason: 'x' }).expect(200);
});

it('admins and the super admin set any price; an admin without the permission cannot (D-057)', async () => {
  const course = await createCourse(t.prisma, (await createUser(t.prisma, 'TEACHER')).id);
  const patch = (user: Awaited<ReturnType<typeof createUser>>, body: object) => t.http().patch(api(`/courses/${course.id}`)).set(bearer(t.tokenFor(user))).send(body);
  expect((await patch(await superAdmin(), { lockVersion: 0, price: 700 }).expect(200)).body.price).toBe('700.00');
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  expect((await patch(admin, { lockVersion: 1, price: 800 }).expect(200)).body.price).toBe('800.00');
  expect((await patch(admin, { lockVersion: 2, price: 5 })).body.code).toBe('PRICE_BELOW_GATEWAY_MIN');
  expect((await patch(await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: without('admin', 'admin.courses.setPrice') }), { lockVersion: 2, price: 900 })).body.code).toBe('PERMISSION_DENIED');
  // A course the admin created and handed over: they stay on it as a teacher and still set the price.
  const own = await createCourse(t.prisma, admin.id);
  const A = bearer(t.tokenFor(admin));
  await t.http().put(api(`/admin/courses/${own.id}/admin`)).set(A).send({ userId: (await createUser(t.prisma, 'TEACHER')).id, reason: 'handover' }).expect(200);
  await t.http().patch(api(`/courses/${own.id}`)).set(A).send({ lockVersion: 1, price: 600 }).expect(200);
});

it('a price does not carry other fields past the edit permission', async () => {
  const teacher = await createUser(t.prisma, 'TEACHER', { permissions: without('studio', 'studio.courses.update') });
  const course = await createCourse(t.prisma, teacher.id);
  const patch = (body: object) => t.http().patch(api(`/courses/${course.id}`)).set(bearer(t.tokenFor(teacher))).send(body);
  expect((await patch({ lockVersion: 0, price: 500, title: 'x' })).body.code).toBe('PERMISSION_DENIED');
  await patch({ lockVersion: 0, price: 500 }).expect(200);
});

it('the pricing migration gives admins the price and takes pricing from teachers (D-057)', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: without('admin', 'admin.courses.setPrice') });
  const noCourses = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: ['admin.orders.view'] });
  const teacher = await createUser(t.prisma, 'TEACHER');
  const onlyPricing = await createUser(t.prisma, 'TEACHER', { permissions: ['studio.pricing.view', 'studio.pricing.setPrice'] });
  const sql = readFileSync(join(__dirname, '../../../packages/db/prisma/sql/009_pricing_access.sql'), 'utf8').replace(/^--.*$/gm, '');
  const run = () => t.prisma.$transaction(async (tx) => { for (const s of sql.split(/;\s*$/m)) if (s.trim()) await tx.$executeRawUnsafe(s); });
  const keys = async (id: string) => [...((await t.prisma.user.findUniqueOrThrow({ where: { id } })).permissions as string[])].sort();
  for (let i = 0; i < 2; i++) { // the second run changes nothing
    await run();
    expect(await keys(admin.id)).toEqual([...ALL_PERMISSIONS.admin].sort());
    expect(await keys(noCourses.id)).toEqual(['admin.orders.view']);
    expect(await keys(teacher.id)).toEqual(ALL_PERMISSIONS.studio.filter((k) => !k.startsWith('studio.pricing.')).sort());
    expect(await keys(onlyPricing.id)).toEqual([]);
  }
});

it('the home page migration gives the builder to admins who publish About and Contact', async () => {
  const home = ['view', 'update', 'publish'].map((a) => `admin.homePage.${a}` as PermissionKey);
  const publisher = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: without('admin', ...home) });
  const some = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: ['admin.sitePages.view', 'admin.sitePages.publish', 'admin.homePage.view'] });
  const editor = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: ['admin.sitePages.view', 'admin.sitePages.update'] });
  const sql = readFileSync(join(__dirname, '../../../packages/db/prisma/sql/011_home_page_access.sql'), 'utf8').replace(/^--.*$/gm, '');
  const keys = async (id: string) => [...((await t.prisma.user.findUniqueOrThrow({ where: { id } })).permissions as string[])].sort();
  for (let i = 0; i < 2; i++) { // the second run changes nothing
    await t.prisma.$transaction(async (tx) => { for (const s of sql.split(/;\s*$/m)) if (s.trim()) await tx.$executeRawUnsafe(s); });
    expect(await keys(publisher.id)).toEqual([...ALL_PERMISSIONS.admin].sort());
    expect(await keys(some.id)).toEqual(['admin.sitePages.view', 'admin.sitePages.publish', ...home].sort());
    expect(await keys(editor.id)).toEqual(['admin.sitePages.update', 'admin.sitePages.view']);
  }
});

it('a new teacher template has everything except pricing and coupons (D-057)', async () => {
  const old = await t.prisma.roleTemplate.findUniqueOrThrow({ where: { role: 'TEACHER' } });
  await withSystem(t.prisma, 'test', (tx) => tx.roleTemplate.delete({ where: { role: 'TEACHER' } }));
  await t.app.get(PermissionsService).onApplicationBootstrap();
  expect((await t.app.get(PermissionsService).template('TEACHER')).keys).toEqual(ALL_PERMISSIONS.studio.filter((k) => !k.startsWith('studio.pricing.')));
  await withSystem(t.prisma, 'test', (tx) => tx.roleTemplate.update({ where: { role: 'TEACHER' }, data: { version: old.version } }));
});

it('hierarchy: only the Super Admin manages Admins; nobody changes a Super Admin', async () => {
  const sup = await superAdmin();
  const S = bearer(t.tokenFor(sup));
  const a1 = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const a2 = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A1 = bearer(t.tokenFor(a1));
  expect((await t.http().post(api(`/admin/users/${a2.id}/suspend`)).set(A1).send({ reason: 'x' })).body.code).toBe('PERMISSION_DENIED');
  expect((await t.http().post(api(`/admin/users/${sup.id}/reset-password`)).set(A1).send({ mode: 'temp' })).body.code).toBe('PERMISSION_DENIED');
  expect((await t.http().post(api(`/admin/users/${sup.id}/suspend`)).set(S).send({ reason: 'x' })).body.code).toBe('PERMISSION_DENIED');
  await t.http().post(api(`/admin/users/${a2.id}/suspend`)).set(S).send({ reason: 'left the team' }).expect(200);
  // Super Admin pages are hidden from Admins.
  for (const p of ['/admin/permissions/people?role=ADMIN', '/admin/permissions/templates', '/admin/admins']) expect((await t.http().get(api(p)).set(A1)).status).toBe(404);
  // The super admin has no editable permissions.
  expect((await t.http().put(api(`/admin/permissions/people/${sup.id}`)).set(S).send({ keys: [], reason: 'x' })).status).toBe(404);
});

it('templates: one per role, versioned, copied on account creation and on request', async () => {
  const S = bearer(t.tokenFor(await superAdmin()));
  const before = (await t.http().get(api('/admin/permissions/templates')).set(S)).body.find((x: { role: string }) => x.role === 'TEACHER');
  const keys = without('studio', 'studio.courses.delete', 'studio.earnings.view');
  const saved = (await t.http().put(api('/admin/permissions/templates/TEACHER')).set(S).send({ keys: [...keys, 'admin.users.view', 'bogus'], reason: 'Tighter' }).expect(200)).body;
  expect(saved).toMatchObject({ version: before.version + 1, keys }); // other areas and unknown keys dropped
  expect((await t.http().put(api('/admin/permissions/templates/TEACHER')).set(S).send({ keys })).status).toBe(422); // reason required

  // A new teacher gets the current template; an Admin (with the permission) may create teachers.
  const A = bearer(t.tokenFor(await createUser(t.prisma, 'PLATFORM_ADMIN')));
  const created = (await t.http().post(api('/admin/teachers')).set(A).send({ email: `tpl-${Date.now()}@test.bd`, fullName: 'New T', sendWelcome: false }).expect(201)).body.user;
  const p = (await t.http().get(api(`/admin/permissions/people/${created.id}`)).set(S)).body;
  expect(p).toMatchObject({ role: 'TEACHER', permissionsFrom: saved.version, permissions: keys });

  // Copy to an existing teacher.
  const old = await createUser(t.prisma, 'TEACHER');
  await t.http().post(api('/admin/permissions/templates/TEACHER/copy')).set(S).send({ userIds: [old.id] }).expect(200);
  expect((await t.http().get(api(`/admin/permissions/people/${old.id}`)).set(S)).body.permissions).toEqual(keys);
  expect((await t.http().post(api('/admin/permissions/templates/ADMIN/copy')).set(S).send({ userIds: [old.id] })).status).toBe(404); // not an admin
});

it('Super Admin creates Admins; they start with the Admin template', async () => {
  const S = bearer(t.tokenFor(await superAdmin()));
  const r = (await t.http().post(api('/admin/admins')).set(S).send({ email: `adm-${Date.now()}@test.bd`, fullName: 'Sabina Yasmin' }).expect(201)).body;
  expect(r.tempPassword).toEqual(expect.any(String));
  expect(r.user).toMatchObject({ role: 'PLATFORM_ADMIN', isSuperAdmin: false, mustChangePassword: true });
  const list = (await t.http().get(api('/admin/admins')).set(S)).body;
  expect(list.find((x: { id: string }) => x.id === r.user.id).permissions).toBeGreaterThan(0);
  // Welcome email (sign-in link only; the temporary password is never emailed).
  const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { eventType: 'ADMIN_CREATED', aggregateId: r.user.id } });
  expect(await t.app.get(AuthEmails).teacherWelcome({ outboxId: String(ev.id), aggregateId: r.user.id, payload: ev.payload as Record<string, unknown> })).toBe('sent');
  const log = await t.prisma.notificationLog.findFirstOrThrow({ where: { userId: r.user.id } });
  expect(log).toMatchObject({ template: 'admin_welcome', status: 'SENT' });
  expect(JSON.stringify(log.payload)).not.toContain(r.tempPassword);
});

it('start-up gives existing staff without permissions a copy of their template', async () => {
  const legacy = await createUser(t.prisma, 'TEACHER', { permissions: undefined, permissionsFrom: undefined });
  await t.prisma.$executeRaw`UPDATE users SET permissions = NULL, permissions_from = NULL WHERE id = ${legacy.id}`;
  await t.app.get(PermissionsService).onApplicationBootstrap();
  const u = await t.prisma.user.findUniqueOrThrow({ where: { id: legacy.id } });
  expect((u.permissions as string[]).length).toBeGreaterThan(0);
  expect(u.permissionsFrom).toEqual(expect.any(Number));
});
