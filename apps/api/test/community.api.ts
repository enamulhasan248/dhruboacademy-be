import { bearer, createTestApp, createUser, grantAccess, publishedCourse, resetRateLimits, type TestApp } from './helpers';

// Brief NEW items (D-015 DB/API): reviews, contact form, restore requests, certificate, teacher headline + avatar.
let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));
const api = (p: string) => `/api/v1${p}`;

it('reviews: enrolled students only, one per course and final, rating on the course page, admin hides', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  const { course } = await publishedCourse(t, await createUser(t.prisma, 'TEACHER'));
  const s1 = await createUser(t.prisma, 'STUDENT');
  const s2 = await createUser(t.prisma, 'STUDENT');
  const outsider = await createUser(t.prisma, 'STUDENT');
  await grantAccess(t.prisma, admin.id, s1.id, course.id);
  await grantAccess(t.prisma, admin.id, s2.id, course.id);

  expect((await t.http().put(api(`/me/reviews/${course.id}`)).set(bearer(t.tokenFor(outsider))).send({ rating: 5 })).body.code).toBe('NOT_ENROLLED');
  expect((await t.http().put(api(`/me/reviews/${course.id}`)).set(bearer(t.tokenFor(s1))).send({ rating: 6 })).status).toBe(422);
  const review = (await t.http().put(api(`/me/reviews/${course.id}`)).set(bearer(t.tokenFor(s1))).send({ rating: 5, body: 'Great' }).expect(200)).body;
  const again = await t.http().put(api(`/me/reviews/${course.id}`)).set(bearer(t.tokenFor(s1))).send({ rating: 3, body: 'changed' });
  expect([again.status, again.body.code]).toEqual([409, 'DUPLICATE']);
  await t.http().put(api(`/me/reviews/${course.id}`)).set(bearer(t.tokenFor(s2))).send({ rating: 4 }).expect(200);
  expect((await t.http().get(api(`/me/reviews/${course.id}`)).set(bearer(t.tokenFor(s1)))).body).toMatchObject({ rating: 5, body: 'Great' });

  expect((await t.http().get(api(`/courses/${course.slug}`))).body.rating).toEqual({ average: 4.5, count: 2 });
  const list = (await t.http().get(api(`/reviews?courseId=${course.id}`))).body;
  expect(list.total).toBe(2);
  expect(list.items[0].author).toEqual({ fullName: expect.any(String) });
  expect(list.items[0]).not.toHaveProperty('userId');

  expect((await t.http().post(api(`/admin/reviews/${review.id}/hide`)).set(A).send({})).status).toBe(422); // reason required
  await t.http().post(api(`/admin/reviews/${review.id}/hide`)).set(A).send({ reason: 'spam' }).expect(200);
  expect((await t.http().get(api(`/courses/${course.slug}`))).body.rating).toEqual({ average: 4, count: 1 });
  await t.http().post(api(`/admin/reviews/${review.id}/show`)).set(A).expect(200);
  expect((await t.http().get(api(`/reviews?courseId=${course.id}&minRating=5`))).body.total).toBe(1);
});

it('contact form: public, stored, closed by the admin', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  expect((await t.http().post(api('/contact')).send({ name: 'X', email: 'not-an-email', message: 'hi' })).status).toBe(422);
  await t.http().post(api('/contact')).send({ name: 'Rumana', email: 'rumana@test.bd', message: 'Do you have a Photoshop course?' }).expect(204);
  const inbox = (await t.http().get(api('/admin/contact-messages?status=NEW&pageSize=100')).set(A)).body;
  const msg = inbox.items.find((m: { email: string }) => m.email === 'rumana@test.bd');
  expect(msg).toMatchObject({ status: 'NEW', locale: expect.any(String) });
  expect((await t.http().post(api(`/admin/contact-messages/${msg.id}/handle`)).set(A)).body).toMatchObject({ status: 'HANDLED', handledById: admin.id });
});

it('restore requests: teacher asks once per batch root; restore closes it; decline needs a reason', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  const teacher = await createUser(t.prisma, 'TEACHER');
  const T = bearer(t.tokenFor(teacher));
  const { course, chapter, text } = await publishedCourse(t, teacher);
  await t.http().delete(api(`/nodes/${chapter.id}`)).set(T).expect(200);

  expect((await t.http().post(api(`/nodes/${text.id}/restore-request`)).set(T).send({})).body.code).toBe('NOT_BATCH_ROOT');
  const req = (await t.http().post(api(`/nodes/${chapter.id}/restore-request`)).set(T).send({ reason: 'deleted by mistake' })).body;
  expect(req.status).toBe('REQUESTED');
  expect((await t.http().post(api(`/nodes/${chapter.id}/restore-request`)).set(T).send({})).body.code).toBe('DUPLICATE');
  const studioList = (await t.http().get(api(`/courses/${course.id}/deleted`)).set(T)).body;
  expect(studioList[0]).toMatchObject({ id: chapter.id, deletedByName: 'Test TEACHER', restoreRequest: { status: 'REQUESTED', reason: 'deleted by mistake' } });

  await t.http().post(api(`/admin/nodes/${chapter.id}/restore`)).set(A).send({ reason: 'teacher asked' }).expect(200);
  expect((await t.prisma.nodeRestoreRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe('RESTORED');

  await t.http().delete(api(`/nodes/${chapter.id}`)).set(T).expect(200);
  const again = (await t.http().post(api(`/nodes/${chapter.id}/restore-request`)).set(T).send({})).body;
  expect((await t.http().post(api(`/admin/restore-requests/${again.id}/decline`)).set(A).send({})).status).toBe(422);
  expect((await t.http().post(api(`/admin/restore-requests/${again.id}/decline`)).set(A).send({ reason: 'outdated content' })).body).toMatchObject({ status: 'DECLINED', resolutionNote: 'outdated content' });
});

it('certificate only after completion; teacher headline on public pages', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const teacher = await createUser(t.prisma, 'TEACHER');
  const T = bearer(t.tokenFor(teacher));
  const { course, text, pdfLesson, videoLesson } = await publishedCourse(t, teacher);
  const s = await createUser(t.prisma, 'STUDENT');
  const S = bearer(t.tokenFor(s));
  await grantAccess(t.prisma, admin.id, s.id, course.id);
  expect((await t.http().get(api(`/me/courses/${course.id}/certificate`)).set(S)).status).toBe(404);
  for (const n of [text, pdfLesson, videoLesson]) await t.http().put(api(`/me/progress/${n.id}`)).set(S).send({ completed: true }).expect(200);
  expect((await t.http().get(api(`/me/courses/${course.id}/certificate`)).set(S)).body).toMatchObject({ studentName: 'Test STUDENT', courseTitle: course.title, teachers: ['Test TEACHER'], completedAt: expect.any(String) });

  expect((await t.http().patch(api('/me')).set(T).send({ headline: 'Maths tutor · 10 years', avatarMediaId: 'x' })).status).toBe(422);
  expect((await t.http().patch(api('/me')).set(T).send({ headline: 'Maths tutor · 10 years' })).body).toMatchObject({ headline: 'Maths tutor · 10 years', bio: null });
  expect((await t.http().get(api(`/teachers/${teacher.id}`))).body.headline).toBe('Maths tutor · 10 years');
  expect((await t.http().get(api(`/courses/${course.slug}`))).body.teachers[0].headline).toBe('Maths tutor · 10 years');
});

it('avatar: own image upload becomes a public photo', async () => {
  const s = await createUser(t.prisma, 'STUDENT');
  const S = bearer(t.tokenFor(s));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
  expect((await t.http().post(api('/me/avatar')).set(S).send({ filename: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10 })).body.details.fields).toEqual({ mimeType: 'FILE_TYPE' });
  const { assetId, upload } = (await t.http().post(api('/me/avatar')).set(S).send({ filename: 'me.png', mimeType: 'image/png', sizeBytes: png.length })).body;
  const form = new FormData();
  for (const [k, v] of Object.entries(upload.post.fields as Record<string, string>)) form.append(k, v);
  form.append('file', new Blob([png], { type: 'image/png' }), 'me.png');
  expect((await fetch(upload.post.url, { method: 'POST', body: form })).ok).toBe(true);
  const other = await createUser(t.prisma, 'STUDENT');
  expect((await t.http().post(api(`/me/avatar/${assetId}/complete`)).set(bearer(t.tokenFor(other)))).status).toBe(404);
  const me = (await t.http().post(api(`/me/avatar/${assetId}/complete`)).set(S)).body;
  expect(me.avatarUrl).toContain(`/media/${assetId}/public`);
  expect((await t.http().get(api(`/media/${assetId}/public`))).status).toBe(302);
  expect((await t.http().patch(api('/me')).set(S).send({ avatarMediaId: null })).body.avatarUrl).toBeNull();
});
