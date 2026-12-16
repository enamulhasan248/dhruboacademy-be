import { RedisService } from '../src/infra/redis';
import { bearer, createTestApp, createUser, grantAccess, personas, publishedCourse, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let c: Awaited<ReturnType<typeof publishedCourse>>;
let student: { id: string; role: 'STUDENT' };
let st: Record<string, string>;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  c = await publishedCourse(t, p.users.COURSE_ADMIN);
  student = (await createUser(t.prisma, 'STUDENT')) as typeof student;
  await grantAccess(t.prisma, p.users.PLATFORM_ADMIN.id, student.id, c.course.id);
  st = bearer(t.tokenFor(student));
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const api = (path: string) => `/api/v1${path}`;
const outsider = () => bearer(p.token('STUDENT')!); // not enrolled

describe('catalog (V-01, V-02, V-03, #12)', () => {
  it('lists published courses with teachers, price and content counts; filters and pages', async () => {
    const r = await t.http().get(api(`/courses?teacherId=${p.users.COURSE_ADMIN.id}&price=paid&language=bn`));
    const item = r.body.items.find((x: { id: string }) => x.id === c.course.id);
    expect(item).toMatchObject({
      slug: c.course.slug, price: '1000.00', currency: 'BDT', language: 'bn', status: 'PUBLISHED', studentCount: 1,
      counts: { chapters: 1, lessons: 3, videos: 1, pdfs: 1, images: 0, files: 0, quizzes: 1 },
      teachers: [{ id: p.users.COURSE_ADMIN.id, fullName: p.users.COURSE_ADMIN.fullName, headline: null }],
    });
    expect((await t.http().get(api('/courses?price=free'))).body.items.find((x: { id: string }) => x.id === c.course.id)).toBeUndefined();
    expect((await t.http().get(api(`/courses?pageSize=1`))).body).toMatchObject({ page: 1, pageSize: 1, items: [expect.anything()] });
    // Draft courses (the persona course) never appear.
    expect((await t.http().get(api('/courses?pageSize=100'))).body.items.find((x: { id: string }) => x.id === p.course.id)).toBeUndefined();
  });

  it('search logs every term with its result count (zero-result first in #12)', async () => {
    const term = `nothing-${Date.now()}`;
    expect((await t.http().get(api(`/search?q=${term}`))).body.total).toBe(0);
    expect(await t.prisma.searchLog.findFirst({ where: { query: term } })).toMatchObject({ resultCount: 0, normalizedQuery: term });
    const hit = await t.http().get(api(`/search?q=${encodeURIComponent(c.course.title)}`));
    expect(hit.body.items[0].id).toBe(c.course.id);
  });

  it('course page by slug or old slug; unpublished pages only for owners', async () => {
    const d = await t.http().get(api(`/courses/${c.course.slug}`));
    expect(d.body).toMatchObject({ id: c.course.id, overview: { type: 'doc' }, courseAdminId: p.users.COURSE_ADMIN.id, rating: null });
    expect((await t.http().get(api(`/courses/${p.course.slug}`))).status).toBe(404); // draft
    expect((await t.http().get(api(`/courses/${p.course.slug}`)).set(bearer(p.token('COURSE_TEACHER')!))).status).toBe(200);
    expect((await t.http().get(api('/courses/no-such-course'))).status).toBe(404);
    // Renamed slug: ad links with the old slug still resolve, and the body names the canonical slug.
    const other = await publishedCourse(t, p.users.COURSE_ADMIN);
    const cur = (await t.http().get(api(`/studio/courses/${other.course.id}`)).set(other.tk)).body;
    await t.http().patch(api(`/courses/${other.course.id}`)).set(other.tk).send({ lockVersion: cur.lockVersion, slug: `${cur.slug}-new` }).expect(200);
    expect((await t.http().get(api(`/courses/${cur.slug}`))).body.slug).toBe(`${cur.slug}-new`);
  });

  it('outline: titles only, nested, cached in Redis and dropped on change', async () => {
    const redis = t.app.get(RedisService).client;
    await redis.del(`outline:${c.course.id}`);
    const o = (await t.http().get(api(`/courses/${c.course.slug}/outline`))).body;
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ nodeType: 'CHAPTER', title: 'অধ্যায় ১' });
    expect(o[0].children.map((x: { title: string; contentKind: string | null; isFreePreview: boolean }) => [x.title, x.contentKind, x.isFreePreview])).toEqual([
      ['Text lesson', 'TEXT', true], ['PDF lesson', 'PDF', false], ['Video lesson', 'VIDEO', false], ['Quiz', null, false],
    ]);
    expect(JSON.stringify(o)).not.toContain('hello'); // no lesson bodies
    expect(await redis.exists(`outline:${c.course.id}`)).toBe(1);
    await t.http().post(api(`/nodes/${c.videoLesson.id}/unpublish`)).set(c.tk).expect(200);
    expect(await redis.exists(`outline:${c.course.id}`)).toBe(0);
    expect((await t.http().get(api(`/courses/${c.course.slug}/outline`))).body[0].children).toHaveLength(3);
    await t.http().post(api(`/nodes/${c.videoLesson.id}/publish`)).set(c.tk).expect(200);
  });

  it('teachers directory (D-015)', async () => {
    const published = await t.prisma.course.count({ where: { courseAdminId: p.users.COURSE_ADMIN.id, status: 'PUBLISHED', deletedAt: null } });
    const r = await t.http().get(api(`/teachers?q=${encodeURIComponent(p.users.COURSE_ADMIN.fullName)}&pageSize=100`));
    expect(r.body.items.find((x: { id: string }) => x.id === p.users.COURSE_ADMIN.id)).toMatchObject({ headline: null, publishedCourseCount: published });
    expect((await t.http().get(api(`/teachers/${p.users.COURSE_ADMIN.id}`))).body.publishedCourseCount).toBe(published);
    expect((await t.http().get(api(`/teachers/${p.users.STUDENT.id}`))).status).toBe(404);
  });
});

describe('lesson access (S-03, V-04, X-03)', () => {
  it('free preview for visitors; paywall for others; hidden lessons 404; teachers always', async () => {
    const free = await t.http().get(api(`/nodes/${c.text.id}`));
    expect(free.body).toMatchObject({ node: { id: c.text.id, isFreePreview: true }, revision: { contentKind: 'TEXT', body: { type: 'doc' } }, prevId: null, nextId: c.pdfLesson.id });
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`))).body.code).toBe('NOT_ENROLLED');
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`)).set(outsider())).body.code).toBe('NOT_ENROLLED');
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`)).set(st)).body.revision).toMatchObject({ contentKind: 'PDF', mediaAssetId: c.pdf.id });
    await t.http().post(api(`/nodes/${c.pdfLesson.id}/unpublish`)).set(c.tk).expect(200);
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`)).set(st)).status).toBe(404);
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`)).set(c.tk)).status).toBe(200);
    await t.http().post(api(`/nodes/${c.pdfLesson.id}/publish`)).set(c.tk).expect(200);
    expect((await t.http().get(api(`/nodes/${c.chapter.id}`)).set(st)).status).toBe(404); // containers aren't pages
  });

  it('signed URLs per view: 5 min for files, video token, logged, never cached', async () => {
    const r = await t.http().get(api(`/media/${c.pdf.id}/url?nodeId=${c.pdfLesson.id}`)).set(st);
    expect(r.status).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body).toMatchObject({ kind: 'PDF', url: expect.stringContaining('X-Amz-Signature') });
    const ttl = new Date(r.body.expiresAt).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(4 * 60_000);
    expect(ttl).toBeLessThanOrEqual(5 * 60_000);
    const v = await t.http().get(api(`/media/${c.video.id}/url?nodeId=${c.videoLesson.id}`)).set(st);
    expect(new Date(v.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(110 * 60_000);
    expect((await t.http().get(api(`/media/${c.pdf.id}/url?nodeId=${c.pdfLesson.id}`)).set(outsider())).body.code).toBe('NOT_ENROLLED');
    expect((await t.http().get(api(`/media/${c.pdf.id}/url?nodeId=${c.text.id}`)).set(st)).status).toBe(404); // not in that lesson
    const logs = await t.prisma.mediaAccessLog.findMany({ where: { mediaAssetId: c.pdf.id }, orderBy: { id: 'asc' } });
    expect(logs.map((l) => [l.granted, l.denyReason])).toEqual([[true, null], [false, 'NOT_ENROLLED'], [false, 'NOT_IN_LESSON']]);
  });

  it('thumbnails: stable public link that redirects to a fresh signed URL', async () => {
    const course = (await t.http().get(api(`/studio/courses/${c.course.id}`)).set(c.tk)).body;
    await t.http().patch(api(`/courses/${c.course.id}`)).set(c.tk).send({ lockVersion: course.lockVersion, thumbnailMediaId: c.image.id }).expect(200);
    const card = (await t.http().get(api(`/courses/${c.course.slug}`))).body;
    expect(card.thumbnailUrl).toBe(`http://localhost:4000/api/v1/media/${c.image.id}/public`);
    const r = await t.http().get(api(`/media/${c.image.id}/public`));
    expect(r.status).toBe(302);
    expect(r.headers.location).toContain('X-Amz-Signature');
    expect((await t.http().get(api(`/media/${c.pdf.id}/public`))).status).toBe(404); // private files never
  });
});

describe('progress (S-06)', () => {
  it('keeps the highest values, never un-completes, moves the resume pointer, computes the percent', async () => {
    const put = (nodeId: string, body: object, who = st) => t.http().put(api(`/me/progress/${nodeId}`)).set(who).send(body);
    expect((await put(c.text.id, { timeSpentSeconds: 30 })).body).toMatchObject({ status: 'IN_PROGRESS', timeSpentSeconds: 30, coursePercent: 0 });
    expect((await put(c.text.id, { timeSpentSeconds: 10, completed: true })).body).toMatchObject({ status: 'COMPLETED', timeSpentSeconds: 30 });
    expect((await put(c.text.id, { timeSpentSeconds: 40, completed: false })).body).toMatchObject({ status: 'COMPLETED', timeSpentSeconds: 40 });
    const pdf = await put(c.pdfLesson.id, { positionPage: 3 });
    expect(pdf.body).toMatchObject({ positionPage: 3, coursePercent: 33.33 });
    expect((await put(c.chapter.id, {})).body.code).toBe('PROGRESS_NODE_NOT_LESSON');
    expect((await put(c.text.id, {}, outsider())).body.code).toBe('NOT_ENROLLED');

    const mine = (await t.http().get(api('/me/courses')).set(st)).body;
    expect(mine).toEqual([expect.objectContaining({ courseId: c.course.id, status: 'ACTIVE', source: 'MANUAL_GRANT', progressPercent: 33.33, lessonsDone: 1, lessonsTotal: 3, lastNodeId: c.pdfLesson.id, course: expect.objectContaining({ slug: c.course.slug }) })]);
    const tree = (await t.http().get(api(`/me/courses/${c.course.id}/progress`)).set(st)).body;
    expect(tree.tree[0].children.map((x: { status: string | null }) => x.status)).toEqual(['COMPLETED', 'IN_PROGRESS', null, null]);
    expect((await t.http().get(api(`/me/courses/${c.course.id}/progress`)).set(outsider())).status).toBe(404);

    await put(c.pdfLesson.id, { completed: true });
    await put(c.videoLesson.id, { positionSeconds: 95, completed: true });
    const done = (await t.http().get(api(`/me/courses/${c.course.id}/progress`)).set(st)).body;
    expect(done).toMatchObject({ percent: 100, completedAt: expect.any(String) }); // the DB stamps completion at 100 %
  });
});

describe('quizzes (S-05)', () => {
  it('start / resume, save, submit with review; attempts limit; never someone else’s attempt', async () => {
    const limited = await publishedCourse(t, p.users.COURSE_ADMIN, { maxAttempts: 1 });
    await grantAccess(t.prisma, p.users.PLATFORM_ADMIN.id, student.id, limited.course.id);
    const qid = limited.quizId;
    expect((await t.http().get(api(`/quizzes/${qid}`)).set(st)).body).toMatchObject({ questionCount: 2, attemptsUsed: 0, attemptsLeft: 1, inProgressAttemptId: null });
    const a = (await t.http().post(api(`/quizzes/${qid}/attempts`)).set(st)).body;
    expect(a).toMatchObject({ status: 'IN_PROGRESS', attemptNo: 1, result: null });
    expect(JSON.stringify(a)).not.toContain('isCorrect'); // the key stays on the server
    expect((await t.http().post(api(`/quizzes/${qid}/attempts`)).set(st)).body.id).toBe(a.id); // resume
    const [q1, q2] = a.questions;
    const right = (q: { options: { id: string; label: string }[] }) => q.options.find((o) => ['4', '6'].includes(o.label))!.id;
    expect((await t.http().put(api(`/attempts/${a.id}/answers`)).set(st).send({ answers: [{ questionId: q1.id, selectedOptionIds: [q2.options[0].id] }] })).body.code).toBe('INVALID_ANSWER');
    await t.http().put(api(`/attempts/${a.id}/answers`)).set(st).send({ answers: [{ questionId: q1.id, selectedOptionIds: [right(q1)] }] }).expect(204);
    expect((await t.http().get(api(`/attempts/${a.id}`)).set(outsider())).status).toBe(404);

    const done = (await t.http().post(api(`/attempts/${a.id}/submit`)).set(st)).body;
    expect(done.result).toEqual({ scorePoints: '1.00', maxPoints: '2.00', scorePercent: '50.00', passed: false }); // pass mark 60 %
    expect(done.questions.map((q: { isCorrect: boolean }) => q.isCorrect).sort()).toEqual([false, true]);
    expect(done.questions[0].options.some((o: { isCorrect?: boolean }) => o.isCorrect)).toBe(true); // review shown
    expect((await t.http().post(api(`/attempts/${a.id}/submit`)).set(st)).body.code).toBe('ATTEMPT_FINAL');
    expect((await t.http().post(api(`/quizzes/${qid}/attempts`)).set(st)).body.code).toBe('QUIZ_ATTEMPTS_EXHAUSTED');
    expect((await t.http().get(api(`/me/attempts?quizId=${qid}`)).set(st)).body).toEqual([expect.objectContaining({ id: a.id, scorePercent: '50.00', passed: false })]);
    // Teachers preview without enrolling; their attempts are flagged (excluded from analytics #8).
    const preview = (await t.http().post(api(`/quizzes/${qid}/attempts`)).set(limited.tk)).body;
    expect((await t.prisma.quizAttempt.findUniqueOrThrow({ where: { id: preview.id } })).isTeacherPreview).toBe(true);
    expect((await t.http().post(api(`/quizzes/${qid}/attempts`)).set(outsider())).body.code).toBe('NOT_ENROLLED');
  });
});
