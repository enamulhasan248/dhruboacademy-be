import { bearer, createTestApp, createUser, publishedCourse, resetRateLimits, type TestApp } from './helpers';

// W3-28…30 Site pages: admin-editable /about and /contact (drafts, versioned publish, history, images),
// plus the contact form taking email or phone.
let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));
const api = (p: string) => `/api/v1${p}`;
const L = (en: string, bn = `${en} (বাংলা)`) => ({ en, bn });
const contact = (title: string) => ({
  kicker: L('Contact'), title: L(title), intro: L('Questions? Reach out.'), location: L('Dhaka, Bangladesh'), note: L('We reply within 2 hours'), strip: L(''),
  email: 'support@dhruboacademy.com', phone: '+880 1700-000000', whatsapp: true, mapUrl: 'https://maps.google.com/?q=Dhaka',
});

it('draft → publish (versioned, optimistic lock) → public read → history; others get 404', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  const teacher = bearer(t.tokenFor(await createUser(t.prisma, 'TEACHER')));
  expect((await t.http().get(api('/admin/site-pages')).set(teacher)).status).toBe(404);
  expect((await t.http().put(api('/admin/site-pages/contact/draft')).set(teacher).send({ content: contact('x') })).status).toBe(404);
  expect((await t.http().get(api('/admin/site-pages/terms')).set(A)).status).toBe(404);

  const before = (await t.http().get(api('/admin/site-pages')).set(A)).body.find((r: { page: string }) => r.page === 'contact');
  const base: number = before.version;
  if (!base) expect((await t.http().get(api('/site-pages/contact'))).status).toBe(404);

  // Draft: English required, Bangla may wait; bad formats refused with field codes.
  const bad = await t.http().put(api('/admin/site-pages/contact/draft')).set(A).send({ content: { ...contact('Hi'), email: 'x@y', title: { en: '', bn: '' } } });
  expect(bad.status).toBe(422);
  expect(bad.body.details.fields).toEqual({ email: 'EMAIL', 'title|en': 'REQUIRED' });
  const draft = (await t.http().put(api('/admin/site-pages/contact/draft')).set(A).send({ content: { ...contact('Draft title'), intro: { en: 'Only English', bn: '' }, extra: 'dropped' } })).body;
  expect(draft.draft).toMatchObject({ title: { en: 'Draft title' }, intro: { en: 'Only English', bn: '' } });
  expect(draft.draft).not.toHaveProperty('extra');
  expect((await t.http().get(api('/admin/site-pages')).set(A)).body.find((r: { page: string }) => r.page === 'contact').hasDraft).toBe(true);

  const pub = (await t.http().post(api('/admin/site-pages/contact/publish')).set(A).send({ content: contact('Get in touch'), note: 'New phone', baseVersion: base })).body;
  expect(pub).toMatchObject({ version: base + 1, draft: null, publishedBy: { fullName: admin.fullName } });
  expect(pub.history[0]).toMatchObject({ version: base + 1, note: 'New phone', content: { title: { en: 'Get in touch' } } });

  // Someone else published meanwhile: the stale editor gets 409.
  expect((await t.http().post(api('/admin/site-pages/contact/publish')).set(A).send({ content: contact('Old tab'), baseVersion: base })).body.code).toBe('STALE_WRITE');

  const live = (await t.http().get(api('/site-pages/contact'))).body;
  expect(live).toMatchObject({ page: 'contact', version: base + 1, content: { title: { en: 'Get in touch' }, whatsapp: true } });

  // The web is told to drop its cache, in the same transaction; audit rows say who did it.
  expect(await t.prisma.outboxEvent.count({ where: { eventType: 'SITE_PAGE_PUBLISHED', aggregateId: 'contact' } })).toBeGreaterThan(0);
  expect(await t.prisma.auditLog.count({ where: { tableName: 'site_pages', appAction: 'SITE_PAGE_PUBLISHED', actorUserId: admin.id } })).toBeGreaterThan(0);

  // Discard is a no-op without a draft; with one, it clears it.
  await t.http().put(api('/admin/site-pages/contact/draft')).set(A).send({ content: contact('Second draft') }).expect(200);
  await t.http().delete(api('/admin/site-pages/contact/draft')).set(A).expect(204);
  expect((await t.http().get(api('/admin/site-pages/contact')).set(A)).body.draft).toBeNull();
});

it('history is append-only and the rules hold in the database', async () => {
  const v = await t.prisma.sitePageVersion.findFirst({ where: { page: 'contact' } });
  await expect(t.prisma.sitePageVersion.update({ where: { id: v!.id }, data: { note: 'edited' } })).rejects.toThrow(/SITE_VERSION_IMMUTABLE/);
  await expect(t.prisma.sitePage.create({ data: { page: 'terms' } })).rejects.toThrow();
});

it('image slots: only images we serve; upload returns a stable public link', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  expect((await t.http().post(api('/admin/site-pages/images')).set(A).send({ filename: 'x.gif', mimeType: 'image/gif', sizeBytes: 10 })).status).toBe(422);
  expect((await t.http().post(api('/admin/site-pages/images')).set(A).send({ filename: 'x.png', mimeType: 'image/png', sizeBytes: 3 * 1024 * 1024 })).status).toBe(422);
  const up = (await t.http().post(api('/admin/site-pages/images')).set(A).send({ filename: 'map.png', mimeType: 'image/png', sizeBytes: 67 })).body;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const form = new FormData();
  for (const [k, val] of Object.entries(up.upload.post.fields as Record<string, string>)) form.append(k, val);
  form.append('file', new Blob([png], { type: 'image/png' }), 'map.png');
  expect((await fetch(up.upload.post.url, { method: 'POST', body: form })).status).toBeLessThan(300);
  const other = bearer(t.tokenFor(await createUser(t.prisma, 'PLATFORM_ADMIN')));
  expect((await t.http().post(api(`/admin/site-pages/images/${up.assetId}/complete`)).set(other)).status).toBe(404); // not their upload
  const { url } = (await t.http().post(api(`/admin/site-pages/images/${up.assetId}/complete`)).set(A).expect(200)).body;
  expect(url).toBe(`http://localhost:4000/api/v1/media/${up.assetId}/public`);
  expect((await t.http().get(api(`/media/${up.assetId}/public`))).status).toBe(302);

  const about = (light: string) => ({
    kicker: L('About'), title: L('Built for HSC Science'), highlight: L('Excellence'), p1: L('Text'), p2: L(''), caption: L(''), chips: [L(''), L(''), L('')],
    stats: [0, 1, 2, 3].map((i) => ({ title: L(`Card ${i}`), text: L('x') })), storyUrl: '', image: { light, dark: '', alt: L('Map of Bangladesh') },
  });
  expect((await t.http().put(api('/admin/site-pages/about/draft')).set(A).send({ content: about('https://evil.example/x.png') })).body.details.fields).toEqual({ 'image.light': 'IMAGE' });
  expect((await t.http().put(api('/admin/site-pages/about/draft')).set(A).send({ content: about(url) })).body.draft.image.light).toBe(url);
});

it('contact form takes an email or a Bangladeshi phone (stored as +8801…)', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  await t.http().post(api('/contact')).send({ name: 'Nadia', phone: '01712-345678', message: 'Physics batch?' }).expect(204);
  await t.http().post(api('/contact')).send({ name: 'Rafi', email: 'rafi@test.bd', message: 'Hi' }).expect(204);
  expect((await t.http().post(api('/contact')).send({ name: 'X', message: 'no way to reply' })).status).toBe(422);
  expect((await t.http().post(api('/contact')).send({ name: 'X', phone: '12345', message: 'bad phone' })).status).toBe(422);
  const inbox = (await t.http().get(api('/admin/contact-messages?pageSize=100')).set(bearer(t.tokenFor(admin)))).body.items;
  expect(inbox.find((m: { name: string }) => m.name === 'Nadia')).toMatchObject({ phone: '+8801712345678', email: null });
});

it('home carousel (W3-31): course + promo slides, public read hides unpublished courses', async () => {
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  const { course } = await publishedCourse(t, await createUser(t.prisma, 'TEACHER'));
  const slide = { id: 's1', type: 'course', courseId: course.id, on: true, img: { light: '', dark: '' }, alt: '', link: { kind: 'course', courseId: course.id } };
  const promo = { id: 'p1', type: 'promo', on: true, img: { light: '/art/hero-graph-dark.jpg', dark: '' }, alt: 'Offer', link: { kind: 'page', page: '/courses' } };
  const base = (await t.http().get(api('/admin/site-pages')).set(A)).body.find((r: { page: string }) => r.page === 'home').version;
  const unknown = { ...slide, courseId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', link: { kind: 'url', url: 'https://dhruboacademy.tech' } };
  expect((await t.http().post(api('/admin/site-pages/home/publish')).set(A).send({ content: { interval: 5, slides: [unknown] }, baseVersion: base })).body.details.fields).toEqual({ 'slides.0.courseId': 'COURSE' });
  const ok = await t.http().post(api('/admin/site-pages/home/publish')).set(A).send({ content: { interval: 5, slides: [slide, promo] }, note: 'Launch', baseVersion: base });
  expect(ok.body.details).toBeUndefined();
  expect(ok.status).toBe(200);

  const live = (await t.http().get(api('/site-pages/home'))).body;
  expect(live.content).toEqual({ interval: 5, slides: [slide, promo] });
  expect(live.courses[course.id]).toMatchObject({ slug: course.slug, status: 'PUBLISHED' });

  await t.http().post(api(`/courses/${course.id}/unpublish`)).set(A).send({}).expect(200);
  expect((await t.http().get(api('/site-pages/home'))).body.courses).toEqual({});
  // The editor still knows the course (shown as "not published — hidden").
  expect((await t.http().get(api('/admin/site-pages/home')).set(A)).body.content.slides).toHaveLength(2);
});
