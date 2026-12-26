import { withSystem } from '@shikhi/db';
import { bearer, createTestApp, createUser, expectMatrix, personas, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let tk: Record<string, string>;
let courseId: string;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  tk = bearer(p.token('COURSE_TEACHER')!);
  courseId = p.course.id;
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const api = (path: string) => `/api/v1${path}`;
const node = (body: object) => t.http().post(api('/nodes')).set(tk).send({ courseId, ...body });
const draft = (id: string, body: object) => t.http().post(api(`/nodes/${id}/draft`)).set(tk).send(body);
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
let n = 0;
const key = () => `a${(n++).toString(36)}`;

async function media(kind: 'VIDEO' | 'PDF', status: 'READY' | 'PROCESSING') {
  return withSystem(t.prisma, 'test', (tx) =>
    tx.mediaAsset.create({ data: { courseId, kind, provider: 'S3', storageKey: `test/${Date.now()}-${Math.random()}`, originalFilename: 'x', mimeType: kind === 'PDF' ? 'application/pdf' : 'video/mp4', status, createdById: p.users.COURSE_ADMIN.id } }),
  );
}

describe('tree (T-03)', () => {
  it('builds chapter → section → sub-section → lesson; refuses wrong levels and duplicate positions', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'Chapter', sortKey: key() })).body;
    expect(ch).toMatchObject({ depth: 0, status: 'DRAFT', lockVersion: 0 });
    const sec = (await node({ parentId: ch.id, nodeType: 'SECTION', title: 'Section', sortKey: 'a0' })).body;
    const sub = (await node({ parentId: sec.id, nodeType: 'SUBSECTION', title: 'Sub', sortKey: 'a0' })).body;
    const lesson = (await node({ parentId: sub.id, nodeType: 'LESSON', title: 'Lesson', sortKey: 'a0' })).body;
    expect(lesson.depth).toBe(3);
    expect((await node({ parentId: lesson.id, nodeType: 'LESSON', title: 'x', sortKey: 'a1' })).body.code).toBe('INVALID_TREE');
    expect((await node({ parentId: null, nodeType: 'SECTION', title: 'x', sortKey: key() })).body.code).toBe('INVALID_TREE');
    expect((await node({ parentId: sec.id, nodeType: 'SUBSECTION', title: 'dup', sortKey: 'a0' })).body.code).toBe('SORT_KEY_CONFLICT');
    expect((await node({ parentId: sec.id, nodeType: 'SUBSECTION', title: 'x', sortKey: 'a 0' })).body.details.fields.sortKey).toBe('INVALID');
    const tree = (await t.http().get(api(`/courses/${courseId}/nodes`)).set(tk)).body;
    const mine = tree.find((x: { id: string }) => x.id === ch.id);
    expect(mine.children[0].children[0].children[0]).toMatchObject({ id: lesson.id, nodeType: 'LESSON', hasDraft: false, hasLive: false });
  });

  it('moves with a new sortKey under the optimistic lock (one PATCH per drop)', async () => {
    const ch1 = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'C1', sortKey: key() })).body;
    const ch2 = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'C2', sortKey: key() })).body;
    const l = (await node({ parentId: ch1.id, nodeType: 'LESSON', title: 'L', sortKey: 'a0' })).body;
    const moved = await t.http().patch(api(`/nodes/${l.id}`)).set(tk).send({ lockVersion: 0, parentId: ch2.id, sortKey: 'Zz' });
    expect(moved.body).toMatchObject({ parentId: ch2.id, sortKey: 'Zz', lockVersion: 1 });
    expect((await t.http().patch(api(`/nodes/${l.id}`)).set(tk).send({ lockVersion: 0, sortKey: 'b0' })).body.code).toBe('STALE_WRITE');
    expect((await t.http().patch(api(`/nodes/${l.id}`)).set(tk).send({ lockVersion: 1, title: 'x' })).body.details.fields.title).toBe('NOT_ALLOWED');
    expect((await t.http().patch(api(`/nodes/${ch1.id}`)).set(tk).send({ lockVersion: 0, isFreePreview: true })).body.details.fields.isFreePreview).toBe('NOT_ALLOWED');
    expect((await t.http().patch(api(`/nodes/${l.id}`)).set(tk).send({ lockVersion: 1, isFreePreview: true })).body.isFreePreview).toBe(true); // T-08
  });

  it('role × route matrix on content routes', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'M', sortKey: key() })).body;
    const hidden = { anon: 401, STUDENT: 404, TEACHER: 404 };
    await expectMatrix(t, p.token, 'get', api(`/courses/${courseId}/nodes`), { ...hidden, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 200 });
    await expectMatrix(t, p.token, 'post', api(`/nodes/${ch.id}/unpublish`), { ...hidden, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 200 });
    await expectMatrix(t, p.token, 'post', api('/nodes'), { ...hidden, COURSE_TEACHER: 422, COURSE_ADMIN: 422, PLATFORM_ADMIN: 422 }, { courseId, nodeType: 'SECTION', title: 'x', sortKey: 'a0' });
  });
});

describe('drafts + publish (T-04, T-06)', () => {
  it('autosaves one draft with lockVersion; publish makes it live; a new draft never touches the live one', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'D', sortKey: key() })).body;
    const l = (await node({ parentId: ch.id, nodeType: 'LESSON', title: 'Untitled', sortKey: 'a0' })).body;
    const d1 = await draft(l.id, { title: 'পাঠ ১', contentKind: 'TEXT', body: doc('v1') });
    expect(d1.body).toMatchObject({ status: 'DRAFT', title: 'পাঠ ১', lockVersion: 0 });
    expect((await draft(l.id, { title: 'x', contentKind: 'TEXT' })).body.details.fields.lockVersion).toBe('REQUIRED');
    expect((await draft(l.id, { lockVersion: 0, title: 'পাঠ ১', contentKind: 'TEXT', body: doc('v2') })).body.lockVersion).toBe(1);
    expect((await draft(l.id, { lockVersion: 0, title: 'stale', contentKind: 'TEXT' })).body.code).toBe('STALE_WRITE');

    const pub = await t.http().post(api(`/nodes/${l.id}/publish`)).set(tk);
    expect(pub.body).toMatchObject({ status: 'PUBLISHED', title: 'পাঠ ১', hasLive: true, hasDraft: false });
    await draft(l.id, { title: 'পাঠ ১ (edit)', contentKind: 'TEXT', body: doc('v3') });
    const revs = (await t.http().get(api(`/nodes/${l.id}/revisions`)).set(tk)).body;
    expect(revs.live).toMatchObject({ title: 'পাঠ ১', body: doc('v2') });
    expect(revs.draft).toMatchObject({ title: 'পাঠ ১ (edit)', body: doc('v3') });

    // Unpublish, then re-publish: the new draft goes live through sp_publish_lesson.
    await t.http().post(api(`/nodes/${l.id}/unpublish`)).set(tk).expect(200);
    expect((await t.http().post(api(`/nodes/${l.id}/publish`)).set(tk)).body).toMatchObject({ status: 'PUBLISHED', title: 'পাঠ ১ (edit)' });
    // Without a draft, an unpublished lesson simply comes back.
    await t.http().post(api(`/nodes/${l.id}/unpublish`)).set(tk).expect(200);
    expect((await t.http().post(api(`/nodes/${l.id}/publish`)).set(tk)).body.status).toBe('PUBLISHED');
  });

  it('media rules come from the DB: not ready, wrong kind; a lesson never published cannot be shown', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'M', sortKey: key() })).body;
    const l = (await node({ parentId: ch.id, nodeType: 'LESSON', title: 'V', sortKey: 'a0' })).body;
    expect((await t.http().post(api(`/nodes/${l.id}/publish`)).set(tk)).body.code).toBe('LESSON_NOT_PUBLISHABLE');
    const pdf = await media('PDF', 'READY');
    expect((await draft(l.id, { title: 'V', contentKind: 'VIDEO', mediaAssetId: pdf.id })).body.code).toBe('MEDIA_KIND_MISMATCH');
    expect((await draft(l.id, { title: 'V', contentKind: 'VIDEO' })).body.details.fields.mediaAssetId).toBe('REQUIRED');
    const vid = await media('VIDEO', 'PROCESSING');
    await draft(l.id, { title: 'V', contentKind: 'VIDEO', mediaAssetId: vid.id, attachments: [{ mediaAssetId: pdf.id, label: 'Notes' }] }).expect(200);
    expect((await t.http().post(api(`/nodes/${l.id}/publish`)).set(tk)).body.code).toBe('MEDIA_NOT_READY');
    const revs = (await t.http().get(api(`/nodes/${l.id}/revisions`)).set(tk)).body;
    expect(revs.draft.attachments).toEqual([{ mediaAssetId: pdf.id, label: 'Notes', sortOrder: 0 }]);
  });
});

describe('bulk publish', () => {
  const publishMany = (nodeIds: string[]) => t.http().post(api(`/courses/${courseId}/nodes/publish`)).set(tk).send({ nodeIds });
  const status = async (id: string) => (await t.prisma.contentNode.findUniqueOrThrow({ where: { id } })).status;
  const lesson = async (parentId: string, title: string, sortKey: string, withDraft = true) => {
    const l = (await node({ parentId, nodeType: 'LESSON', title, sortKey })).body;
    if (withDraft) await draft(l.id, { title, contentKind: 'TEXT', body: doc(title) }).expect(200);
    return l.id as string;
  };

  it('publishes everything it can: new, unpublished and edited items; reports the rest', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'Bulk', sortKey: key() })).body.id;
    const sec = (await node({ parentId: ch, nodeType: 'SECTION', title: 'S', sortKey: 'a0' })).body.id;
    const fresh = await lesson(sec, 'fresh', 'a0');
    const empty = await lesson(sec, 'empty', 'a1', false);
    const hidden = await lesson(sec, 'hidden', 'a2');
    const edited = await lesson(sec, 'edited', 'a3');
    const quiz = (await node({ parentId: ch, nodeType: 'QUIZ', title: 'No questions', sortKey: 'a1' })).body.id;
    for (const id of [hidden, edited]) await t.http().post(api(`/nodes/${id}/publish`)).set(tk).expect(200);
    await t.http().post(api(`/nodes/${hidden}/unpublish`)).set(tk).expect(200);
    await draft(edited, { title: 'edited v2', contentKind: 'TEXT', body: doc('v2') }).expect(200);

    const r = await publishMany([ch, sec, fresh, empty, hidden, edited, quiz]);
    expect(r.status).toBe(200);
    expect(r.body.published).toBe(5);
    expect(r.body.skipped).toHaveLength(2);
    expect(r.body.skipped).toEqual(expect.arrayContaining([{ id: empty, code: 'LESSON_NOT_PUBLISHABLE' }, { id: quiz, code: 'QUIZ_INVALID' }]));
    for (const id of [ch, sec, fresh, hidden, edited]) expect(await status(id)).toBe('PUBLISHED');
    expect((await t.http().get(api(`/nodes/${edited}/revisions`)).set(tk)).body).toMatchObject({ draft: null, live: { title: 'edited v2' } });
    expect((await publishMany([ch, sec, fresh])).body).toEqual({ published: 0, skipped: [] }); // nothing pending
  });

  it('publishes the parents of what went live, and only those', async () => {
    const ch1 = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'P1', sortKey: key() })).body.id;
    const sec = (await node({ parentId: ch1, nodeType: 'SECTION', title: 'S', sortKey: 'a0' })).body.id;
    const live = await lesson(sec, 'already live', 'a0');
    const sibling = await lesson(sec, 'sibling', 'a1');
    await t.http().post(api(`/nodes/${live}/publish`)).set(tk).expect(200);
    const ch2 = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'P2', sortKey: key() })).body.id;
    const empty = await lesson(ch2, 'empty', 'a0', false);

    expect((await publishMany([live, empty])).body).toEqual({ published: 2, skipped: [{ id: empty, code: 'LESSON_NOT_PUBLISHABLE' }] });
    expect([await status(ch1), await status(sec)]).toEqual(['PUBLISHED', 'PUBLISHED']);
    expect([await status(sibling), await status(ch2)]).toEqual(['DRAFT', 'DRAFT']);
  });

  it('ignores deleted items and items of another course', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'Gone', sortKey: key() })).body.id;
    await t.http().delete(api(`/nodes/${ch}`)).set(tk).expect(200);
    const other = await personas(t);
    const foreign = (await t.http().post(api('/nodes')).set(bearer(other.token('COURSE_TEACHER')!)).send({ courseId: other.course.id, parentId: null, nodeType: 'CHAPTER', title: 'Theirs', sortKey: 'a0' })).body.id;
    expect((await publishMany([ch, foreign])).body).toEqual({ published: 0, skipped: [] });
    expect(await status(foreign)).toBe('DRAFT');
  });

  it('role matrix; needs at least one id', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'R', sortKey: key() })).body.id;
    await expectMatrix(t, p.token, 'post', api(`/courses/${courseId}/nodes/publish`), { anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 200 }, { nodeIds: [ch] });
    expect((await publishMany([])).body.code).toBe('VALIDATION_FAILED');
  });
});

describe('soft delete (T-07)', () => {
  it('deletes the whole subtree as one batch; listed once; frozen afterwards', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'Gone', sortKey: key() })).body;
    const sec = (await node({ parentId: ch.id, nodeType: 'SECTION', title: 'S', sortKey: 'a0' })).body;
    await node({ parentId: sec.id, nodeType: 'LESSON', title: 'L', sortKey: 'a0' });
    const del = await t.http().delete(api(`/nodes/${ch.id}`)).set(tk);
    expect(del.body).toMatchObject({ count: 3, deleteBatchId: expect.any(String) });
    const tree = (await t.http().get(api(`/courses/${courseId}/nodes`)).set(tk)).body;
    expect(tree.find((x: { id: string }) => x.id === ch.id)).toBeUndefined();
    const deleted = (await t.http().get(api(`/courses/${courseId}/deleted`)).set(tk)).body;
    expect(deleted.find((x: { id: string }) => x.id === ch.id)).toMatchObject({ count: 3, nodeType: 'CHAPTER' });
    expect(deleted.find((x: { id: string }) => x.id === sec.id)).toBeUndefined(); // not a batch root
    expect((await t.http().patch(api(`/nodes/${sec.id}`)).set(tk).send({ lockVersion: 0, title: 'x' })).body.code).toBe('NODE_DELETED');
    expect((await t.http().delete(api(`/nodes/${ch.id}`)).set(tk)).body.code).toBe('NODE_ALREADY_DELETED');
  });
});

describe('quiz builder (T-05)', () => {
  it('validates at publish with a list of problems, then publishes', async () => {
    const ch = (await node({ parentId: null, nodeType: 'CHAPTER', title: 'Q', sortKey: key() })).body;
    const qn = (await node({ parentId: ch.id, nodeType: 'QUIZ', title: 'Quick check', sortKey: 'a0' })).body;
    expect(qn.quizId).toEqual(expect.any(String));
    const publish = () => t.http().post(api(`/nodes/${qn.id}/publish`)).set(tk);
    expect((await publish()).body).toMatchObject({ code: 'QUIZ_INVALID', details: { problems: [{ problem: 'NO_QUESTIONS' }] } });

    const bad = await t.http().post(api(`/quizzes/${qn.quizId}/questions`)).set(tk).send({
      questionType: 'SINGLE_CHOICE', prompt: doc('2 + 2?'), sortKey: 'a0',
      options: [{ label: '4', isCorrect: true, sortKey: 'a0' }, { label: 'four', isCorrect: true, sortKey: 'a1' }, { label: '5', isCorrect: false, sortKey: 'a2' }],
    });
    expect(bad.status).toBe(201);
    const q = bad.body.questions[0];
    expect(bad.body.problems).toEqual([{ questionId: q.id, problem: 'NEED_ONE_CORRECT' }]);
    expect((await publish()).body.code).toBe('QUIZ_INVALID');

    const fixed = await t.http().patch(api(`/questions/${q.id}`)).set(tk).send({
      questionType: 'SINGLE_CHOICE', prompt: doc('2 + 2?'), sortKey: 'a0',
      options: [{ id: q.options[0].id, label: '4', isCorrect: true, sortKey: 'a0' }, { id: q.options[2].id, label: '5', isCorrect: false, sortKey: 'a1' }],
    });
    expect(fixed.body.problems).toEqual([]);
    expect(fixed.body.questions[0].options.map((o: { label: string }) => o.label)).toEqual(['4', '5']);
    expect(await t.prisma.quizOption.count({ where: { id: q.options[1].id, deletedAt: { not: null } } })).toBe(1); // retired, not deleted
    expect((await publish()).body.status).toBe('PUBLISHED');

    const settings = await t.http().patch(api(`/quizzes/${qn.quizId}`)).set(tk).send({ lockVersion: fixed.body.lockVersion, passPercent: 70, maxAttempts: 3 });
    expect(settings.body).toMatchObject({ passPercent: '70.00', maxAttempts: 3 });
    expect((await t.http().patch(api(`/quizzes/${qn.quizId}`)).set(tk).send({ lockVersion: 0, maxAttempts: 1 })).body.code).toBe('STALE_WRITE');
    const other = await createUser(t.prisma, 'TEACHER');
    expect((await t.http().get(api(`/studio/quizzes/${qn.quizId}`)).set(bearer(t.tokenFor(other)))).status).toBe(404);
  });
});
