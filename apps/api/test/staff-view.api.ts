import { randomUUID } from 'node:crypto';
import { bearer, createTestApp, createUser, expectMatrix, grantAccess, personas, publishedCourse, resetRateLimits, type TestApp } from './helpers';

// D-055: teachers, admins and the super admin look at courses; they are never students.
let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let c: Awaited<ReturnType<typeof publishedCourse>>;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  c = await publishedCourse(t, p.users.COURSE_ADMIN);
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const api = (path: string) => `/api/v1${path}`;
const as = (who: 'TEACHER' | 'COURSE_ADMIN' | 'PLATFORM_ADMIN') => bearer(p.token(who)!);
const staff404 = { anon: 401, TEACHER: 404, COURSE_TEACHER: 404, COURSE_ADMIN: 404, PLATFORM_ADMIN: 404 };

it('buying, learning records and reviews are for students only', async () => {
  const id = randomUUID();
  await expectMatrix(t, p.token, 'post', api('/coupons/check'), { ...staff404, STUDENT: 422 }, { courseId: c.course.id }); // 422: no code
  await expectMatrix(t, p.token, 'post', api('/orders'), { ...staff404, STUDENT: 422 }, { courseId: c.course.id, expectedPrice: 1000 }); // 422: no Idempotency-Key
  await expectMatrix(t, p.token, 'get', api('/me/orders'), { ...staff404, STUDENT: 200 });
  await expectMatrix(t, p.token, 'get', api('/me/courses'), { ...staff404, STUDENT: 200 });
  await expectMatrix(t, p.token, 'put', api(`/me/progress/${c.text.id}`), { ...staff404, STUDENT: 403 }, { completed: true });
  await expectMatrix(t, p.token, 'put', api(`/me/reviews/${c.course.id}`), { ...staff404, STUDENT: 403 }, { rating: 5 });
  const superAdmin = bearer(t.tokenFor(await createUser(t.prisma, 'PLATFORM_ADMIN', { isSuperAdmin: true })));
  for (const path of ['/me/courses', '/me/orders', `/orders/${id}`, `/me/courses/${c.course.id}/progress`, `/me/courses/${c.course.id}/certificate`, `/me/reviews/${c.course.id}`])
    for (const who of [as('COURSE_ADMIN'), as('PLATFORM_ADMIN'), superAdmin]) expect((await t.http().get(api(path)).set(who)).status).toBe(404);
  expect((await t.http().post(api(`/orders/${id}/pay`)).set(as('TEACHER')).set({ 'idempotency-key': id })).status).toBe(404);
});

it('course teachers and admins open every lesson, other teachers only free previews, also after an old purchase', async () => {
  const lesson = (nodeId: string, who: 'TEACHER' | 'COURSE_ADMIN' | 'PLATFORM_ADMIN') => t.http().get(api(`/nodes/${nodeId}`)).set(as(who));
  expect((await lesson(c.pdfLesson.id, 'COURSE_ADMIN')).status).toBe(200);
  expect((await lesson(c.pdfLesson.id, 'PLATFORM_ADMIN')).status).toBe(200);
  await grantAccess(t.prisma, p.users.PLATFORM_ADMIN.id, p.users.TEACHER.id, c.course.id); // as bought before the rule
  expect((await lesson(c.text.id, 'TEACHER')).status).toBe(200);
  expect((await lesson(c.pdfLesson.id, 'TEACHER')).body.code).toBe('NOT_ENROLLED');
  expect((await t.http().get(api(`/media/${c.pdf.id}/url?nodeId=${c.pdfLesson.id}`)).set(as('TEACHER'))).body.code).toBe('NOT_ENROLLED');
  expect((await t.http().post(api(`/quizzes/${c.quizId}/attempts`)).set(as('TEACHER'))).body.code).toBe('NOT_ENROLLED');
  await t.http().post(api(`/courses/${c.course.id}/unpublish`)).set(as('PLATFORM_ADMIN')).send({ reason: 'test' }).expect(200);
  expect((await t.http().get(api(`/courses/${c.course.slug}`)).set(as('TEACHER'))).status).toBe(404);
  await t.http().post(api(`/courses/${c.course.id}/publish`)).set(c.tk).expect(200);
});

it('quiz attempts of admins are previews too, so statistics leave them out', async () => {
  for (const who of ['COURSE_ADMIN', 'PLATFORM_ADMIN'] as const) {
    const a = (await t.http().post(api(`/quizzes/${c.quizId}/attempts`)).set(as(who)).expect(201)).body;
    expect((await t.prisma.quizAttempt.findUniqueOrThrow({ where: { id: a.id } })).isTeacherPreview).toBe(true);
  }
});

it('an admin cannot grant course access to a staff account', async () => {
  for (const who of ['COURSE_TEACHER', 'PLATFORM_ADMIN'] as const) {
    const r = await t.http().post(api('/admin/enrollments')).set(as('PLATFORM_ADMIN')).send({ userId: p.users[who].id, courseId: c.course.id, reason: 'x' });
    expect(r.body).toMatchObject({ code: 'VALIDATION_FAILED', details: { fields: { userId: 'NOT_A_STUDENT' } } });
  }
});
