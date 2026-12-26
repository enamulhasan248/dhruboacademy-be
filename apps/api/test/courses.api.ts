import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadEnv } from '../src/config/env';
import { RedisService } from '../src/infra/redis';
import { JobRegistry } from '../src/jobs/job-registry';
import { CourseCache } from '../src/modules/courses/course-cache';
import { withSystem } from '@shikhi/db';
import { randomUUID } from 'node:crypto';
import { bearer, createTestApp, createUser, expectMatrix, personas, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const as = (who: 'COURSE_ADMIN' | 'COURSE_TEACHER' | 'TEACHER' | 'STUDENT' | 'PLATFORM_ADMIN') => bearer(p.token(who)!);
const api = (path: string) => `/api/v1${path}`;
const detail = async (id: string) => (await t.http().get(api(`/studio/courses/${id}`)).set(as('COURSE_ADMIN'))).body;

/** chapter + published lesson, so the course can be published. */
async function publishableCourse(token: Record<string, string>, courseId: string) {
  const ch = await t.http().post(api('/nodes')).set(token).send({ courseId, parentId: null, nodeType: 'CHAPTER', title: 'অধ্যায় ১', sortKey: 'a0' });
  const ls = await t.http().post(api('/nodes')).set(token).send({ courseId, parentId: ch.body.id, nodeType: 'LESSON', title: 'L1', sortKey: 'a0' });
  await t.http().post(api(`/nodes/${ls.body.id}/draft`)).set(token).send({ title: 'Lesson one', contentKind: 'TEXT', body: { type: 'doc', content: [] } }).expect(200);
  await t.http().post(api(`/nodes/${ls.body.id}/publish`)).set(token).expect(200);
  await t.http().post(api(`/nodes/${ch.body.id}/publish`)).set(token).expect(200);
}

describe('create + list (T-02)', () => {
  it('teacher creates a draft course and becomes its course admin; students cannot', async () => {
    const title = `Spoken English: Basics ${Date.now()}!`;
    const r = await t.http().post(api('/courses')).set(as('TEACHER')).send({ title, language: 'en' });
    expect(r.status).toBe(201);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '');
    expect(r.body).toMatchObject({ slug, status: 'DRAFT', price: '0.00', currency: 'BDT', myRole: 'COURSE_ADMIN', courseAdminId: p.users.TEACHER.id, lockVersion: 0 });
    // A different title with the same Latin letters still gets its own slug.
    const again = await t.http().post(api('/courses')).set(as('TEACHER')).send({ title: `${title}!`, language: 'en' });
    expect(again.body.slug).toMatch(new RegExp(`^${slug}-[0-9a-f]{6}$`));
    // Bangla is no longer a course language; a Bangla title still gets a slug.
    expect((await t.http().post(api('/courses')).set(as('TEACHER')).send({ title: 'x', language: 'bn' })).status).toBe(422);
    const bangla = await t.http().post(api('/courses')).set(as('TEACHER')).send({ title: `বাংলা ব্যাকরণ ${'আ'.repeat(1 + (Date.now() % 200))}` });
    expect(bangla.body.language).toBe('en');
    expect(bangla.body.slug).toMatch(/^course(-[0-9a-f]{6})?$/);
    expect((await t.http().post(api('/courses')).set(as('STUDENT')).send({ title: 'x', language: 'en' })).status).toBe(404);
    expect((await t.http().post(api('/courses')).set(as('TEACHER')).send({ title: `Other ${title}`, language: 'en', slug: again.body.slug })).body.code).toBe('SLUG_TAKEN');
    const mine = await t.http().get(api('/studio/courses')).set(as('TEACHER'));
    expect(mine.body.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining([r.body.id, again.body.id]));
    const others = await t.http().get(api('/studio/courses')).set(as('COURSE_TEACHER'));
    expect(others.body.map((c: { id: string }) => c.id)).not.toContain(r.body.id);
  });

  it('two courses cannot share a name: refused on create and on rename; a deleted course frees its name', async () => {
    const title = `Same name ${Date.now()}`;
    const create = (who: Parameters<typeof as>[0], name: string) => t.http().post(api('/courses')).set(as(who)).send({ title: name, slug: `s-${randomUUID()}` });
    const first = await create('TEACHER', title);
    expect(first.status).toBe(201);
    for (const name of [title, `  ${title.toUpperCase()} `]) {
      const dup = await create('COURSE_ADMIN', name); // another teacher's course counts too
      expect(dup.status).toBe(409);
      expect(dup.body).toMatchObject({ code: 'DUPLICATE', details: { fields: { title: 'TAKEN' } } });
    }
    const patch = (id: string, body: object) => t.http().patch(api(`/courses/${id}`)).set(as('TEACHER')).send(body);
    const second = (await create('TEACHER', `${title} চাঁদ`)).body;
    expect((await create('TEACHER', `${title} চাদ`)).status).toBe(201); // the DB collation calls these equal; they are not
    expect((await patch(second.id, { lockVersion: 0, title })).body.details.fields.title).toBe('TAKEN');
    expect((await patch(second.id, { lockVersion: 0, title: second.title, subtitle: 'Saved' })).status).toBe(200); // its own name
    await t.http().delete(api(`/courses/${first.body.id}`)).set(as('TEACHER')).send({ reason: 'test' }).expect(204);
    expect((await create('TEACHER', title)).status).toBe(201);
  });
});

describe('edit (T-02, CA-03)', () => {
  it('optimistic lock, price for the course admin only, gateway minimum, slug redirect', async () => {
    const c = p.course;
    const v = (await detail(c.id)).lockVersion;
    const renamed = `Renamed ${Date.now()}`;
    const patch = (who: Parameters<typeof as>[0], body: object) => t.http().patch(api(`/courses/${c.id}`)).set(as(who)).send(body);
    expect((await patch('COURSE_TEACHER', { lockVersion: v, title: renamed })).body).toMatchObject({ title: renamed, lockVersion: v + 1, myRole: 'TEACHER' });
    expect((await patch('COURSE_TEACHER', { lockVersion: v, title: 'Again' })).body.code).toBe('STALE_WRITE');
    expect((await patch('COURSE_TEACHER', { lockVersion: v + 1, price: 1500 })).body.details.fields.price).toBe('NOT_ALLOWED');
    expect((await patch('COURSE_ADMIN', { lockVersion: v + 1, price: 5 })).body.code).toBe('PRICE_BELOW_GATEWAY_MIN');
    const priced = await patch('COURSE_ADMIN', { lockVersion: v + 1, price: 1500, slug: `${c.slug}-v2` });
    expect(priced.body).toMatchObject({ price: '1500.00', slug: `${c.slug}-v2` });
    expect(await t.prisma.courseSlugRedirect.count({ where: { oldSlug: c.slug, courseId: c.id } })).toBe(1);
    expect((await patch('COURSE_ADMIN', { lockVersion: priced.body.lockVersion, status: 'PUBLISHED' })).body.details.fields.status).toBe('NOT_ALLOWED');
  });

  it('role × route matrix on course routes', async () => {
    const c = p.course.id;
    const hidden = { anon: 401, STUDENT: 404, TEACHER: 404 };
    await expectMatrix(t, p.token, 'get', api(`/studio/courses/${c}`), { ...hidden, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 404 });
    await expectMatrix(t, p.token, 'get', api(`/courses/${c}/teachers`), { ...hidden, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 404 });
    await expectMatrix(t, p.token, 'get', api(`/courses/${c}/coupons`), { ...hidden, COURSE_TEACHER: 404, COURSE_ADMIN: 200, PLATFORM_ADMIN: 404 });
    await expectMatrix(t, p.token, 'post', api(`/courses/${c}/publish`), { ...hidden, COURSE_TEACHER: 404, COURSE_ADMIN: 422, PLATFORM_ADMIN: 403 });
    // Teacher search: course admins only (a teacher who admins no course gets 404).
    const plain = await createUser(t.prisma, 'TEACHER');
    expect((await t.http().get(api('/studio/teachers')).set(bearer(t.tokenFor(plain)))).status).toBe(404);
    expect((await t.http().get(api('/studio/teachers')).set(as('COURSE_TEACHER'))).status).toBe(404);
    expect((await t.http().get(api('/studio/teachers')).set(as('COURSE_ADMIN'))).status).toBe(200);
  });
});

describe('publish / unpublish / delete (CA-02)', () => {
  it('needs a published lesson; queues cache invalidation; unpublish; delete', async () => {
    const admin = await createUser(t.prisma, 'TEACHER');
    const tk = bearer(t.tokenFor(admin));
    const c = (await t.http().post(api('/courses')).set(tk).send({ title: `Publish me ${Date.now()}`, language: 'en' })).body;
    expect((await t.http().post(api(`/courses/${c.id}/publish`)).set(tk)).body.code).toBe('COURSE_HAS_NO_PUBLISHED_LESSONS');
    await publishableCourse(tk, c.id);
    const pub = await t.http().post(api(`/courses/${c.id}/publish`)).set(tk);
    expect(pub.body).toMatchObject({ status: 'PUBLISHED', publishedAt: expect.any(String) });
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: c.id, eventType: 'COURSE_PUBLISHED' } })).toBe(1);
    expect((await t.http().post(api(`/courses/${c.id}/unpublish`)).set(tk).send({})).body.status).toBe('UNPUBLISHED');
    expect((await t.http().delete(api(`/courses/${c.id}`)).set(tk).send({})).body.details.fields.reason).toBe('REQUIRED');
    await t.http().delete(api(`/courses/${c.id}`)).set(tk).send({ reason: 'duplicate' }).expect(204);
    expect((await t.http().get(api(`/studio/courses/${c.id}`)).set(tk)).status).toBe(404);
  });
});

describe('teachers (CA-01)', () => {
  it('add, remove (role cache busted at once), re-add; course admin and students refused', async () => {
    const c = p.course.id;
    const newT = await createUser(t.prisma, 'TEACHER');
    const nt = bearer(t.tokenFor(newT));
    expect((await t.http().get(api(`/studio/courses/${c}`)).set(nt)).status).toBe(404); // caches NONE
    await t.http().post(api(`/courses/${c}/teachers`)).set(as('COURSE_ADMIN')).send({ userId: newT.id }).expect(201);
    expect((await t.http().get(api(`/studio/courses/${c}`)).set(nt)).status).toBe(200);
    const list = await t.http().delete(api(`/courses/${c}/teachers/${newT.id}`)).set(as('COURSE_ADMIN'));
    expect(list.body.find((x: { userId: string }) => x.userId === newT.id).status).toBe('REMOVED');
    expect((await t.http().get(api(`/studio/courses/${c}`)).set(nt)).status).toBe(404);
    await t.http().post(api(`/courses/${c}/teachers`)).set(as('COURSE_ADMIN')).send({ userId: newT.id }).expect(201);
    expect((await t.http().delete(api(`/courses/${c}/teachers/${p.users.COURSE_ADMIN.id}`)).set(as('COURSE_ADMIN'))).body.code).toBe('CANNOT_REMOVE_COURSE_ADMIN');
    expect((await t.http().post(api(`/courses/${c}/teachers`)).set(as('COURSE_ADMIN')).send({ userId: p.users.STUDENT.id })).body.code).toBe('TEACHER_ROLE_REQUIRED');
    const search = await t.http().get(api(`/studio/teachers?q=${encodeURIComponent(newT.email)}`)).set(as('COURSE_ADMIN'));
    expect(search.body).toEqual([{ id: newT.id, fullName: newT.fullName, email: newT.email }]);
  });
});

describe('coupons (CA-03)', () => {
  it('course admin creates, lists and pauses coupons; bad values refused', async () => {
    const c = p.course.id;
    const code = `SAVE${Date.now().toString().slice(-6)}`;
    const r = await t.http().post(api(`/courses/${c}/coupons`)).set(as('COURSE_ADMIN')).send({ code: code.toLowerCase(), discountType: 'PERCENT', discountValue: 20, maxRedemptions: 10 });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ code, discountValue: '20.00', perUserLimit: 1, isActive: true, activeRedemptions: 0 });
    expect((await t.http().post(api(`/courses/${c}/coupons`)).set(as('COURSE_ADMIN')).send({ code, discountType: 'FIXED', discountValue: 1 })).status).toBe(409);
    expect((await t.http().post(api(`/courses/${c}/coupons`)).set(as('COURSE_ADMIN')).send({ code: 'BIG1', discountType: 'PERCENT', discountValue: 150 })).body.details.fields.discountValue).toBe('INVALID');
    expect((await t.http().patch(api(`/coupons/${r.body.id}`)).set(as('COURSE_ADMIN')).send({ isActive: false })).body.isActive).toBe(false);
    expect((await t.http().patch(api(`/coupons/${r.body.id}`)).set(as('COURSE_TEACHER')).send({ isActive: true })).status).toBe(404);
    expect((await t.http().get(api(`/courses/${c}/coupons`)).set(as('COURSE_ADMIN'))).body.map((x: { id: string }) => x.id)).toContain(r.body.id);
  });
});

describe('cache invalidation job', () => {
  it('drops the Redis outline and calls the web revalidate hook with the course tags', async () => {
    const seen: { secret?: string; body: string }[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c)).on('end', () => {
        seen.push({ secret: req.headers['x-revalidate-secret'] as string, body });
        res.end('{}');
      });
    }).listen(0);
    const port = (server.address() as AddressInfo).port;
    const redis = t.app.get(RedisService);
    const cache = new CourseCache(redis, new JobRegistry(), { ...loadEnv(), WEB_REVALIDATE_URL: `http://127.0.0.1:${port}/api/revalidate`, WEB_REVALIDATE_SECRET: 'sh' });
    await redis.client.set(`outline:${p.course.id}`, '[]');
    expect(await cache.purge(p.course.id)).toBe('revalidated');
    expect(await redis.client.exists(`outline:${p.course.id}`)).toBe(0);
    expect(seen).toEqual([{ secret: 'sh', body: JSON.stringify({ tags: [`course:${p.course.id}`, 'catalog'] }) }]);
    server.close();
  });
});

describe('hashtags (W2-04, W2-06, W1-02)', () => {
  it('any course teacher edits them; normalised, validated, shown, filtered and searched', async () => {
    const tk = as('COURSE_ADMIN');
    const c = (await t.http().post(api('/courses')).set(tk).send({ title: `Tagged ${Date.now()}`, hashtags: ['#Physics', 'hsc_2027', 'physics'] })).body;
    expect(c.hashtags).toEqual(['physics', 'hsc_2027']);
    const bad = (tags: unknown) => t.http().post(api('/courses')).set(tk).send({ title: 'x', hashtags: tags });
    expect((await bad(['a'])).status).toBe(422); // too short
    expect((await bad(['has space'])).status).toBe(422);
    expect((await bad(['x'.repeat(31)])).status).toBe(422);
    expect((await bad(Array.from({ length: 11 }, (_, i) => `tag${i}`))).status).toBe(422);

    await t.http().post(api(`/courses/${c.id}/teachers`)).set(tk).send({ userId: p.users.COURSE_TEACHER.id }).expect(201);
    const tag = `zz${Date.now().toString(36)}`;
    const up = await t.http().patch(api(`/courses/${c.id}`)).set(as('COURSE_TEACHER')).send({ lockVersion: c.lockVersion, hashtags: ['physics', tag] });
    expect(up.body.hashtags).toEqual(['physics', tag]);
    expect(await t.prisma.auditLog.count({ where: { tableName: 'courses', rowId: c.id, changedColumns: { array_contains: ['hashtags'] } } })).toBe(1);

    await publishableCourse(tk, c.id);
    await t.http().post(api(`/courses/${c.id}/publish`)).set(tk).expect(200);
    const ids = async (q: string) => ((await t.http().get(api(`/courses?${q}`))).body.items as { id: string }[]).map((x) => x.id);
    expect(await ids(`tag=${tag}`)).toEqual([c.id]);
    expect(await ids(`tag=%23${tag.toUpperCase()}`)).toEqual([c.id]);
    expect(await ids(`q=${tag}`)).toEqual([c.id]); // plain word matches a hashtag exactly
    expect(await ids(`q=%23${tag.slice(0, 4)}`)).toContain(c.id); // '#zz…' = hashtag prefix
    expect(await ids(`q=%23${tag.slice(1)}`)).not.toContain(c.id);
    expect((await t.http().get(api(`/courses/${c.slug}`))).body.hashtags).toEqual(['physics', tag]);
    expect((await t.http().get(api('/hashtags'))).body).toEqual(expect.arrayContaining([{ tag, courses: 1 }]));
  });
});

describe('thumbnail size (W2-06)', () => {
  it('a course thumbnail is at most 5 MB', async () => {
    const c = (await t.http().post(api('/courses')).set(as('COURSE_ADMIN')).send({ title: `Thumb ${Date.now()}` })).body;
    const image = (sizeBytes: number) =>
      withSystem(t.prisma, 'test', (tx) =>
        tx.mediaAsset.create({ data: { courseId: c.id, kind: 'IMAGE', provider: 'S3', storageKey: `courses/${c.id}/${sizeBytes}/f`, originalFilename: 'f.jpg', mimeType: 'image/jpeg', sizeBytes, status: 'READY', createdById: p.users.COURSE_ADMIN.id } }),
      );
    const big = await image(5 * 1024 * 1024 + 1);
    const r = await t.http().patch(api(`/courses/${c.id}`)).set(as('COURSE_ADMIN')).send({ lockVersion: c.lockVersion, thumbnailMediaId: big.id });
    expect(r.body.details.fields).toEqual({ thumbnailMediaId: 'FILE_TOO_LARGE' });
    const ok = await image(5 * 1024 * 1024);
    await t.http().patch(api(`/courses/${c.id}`)).set(as('COURSE_ADMIN')).send({ lockVersion: c.lockVersion, thumbnailMediaId: ok.id }).expect(200);
  });
});
