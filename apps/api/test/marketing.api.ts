import { withSystem } from '@shikhi/db';
import { createHash, randomUUID } from 'node:crypto';
import { RedisService } from '../src/infra/redis';
import { MarketingService } from '../src/modules/marketing/marketing.service';
import { bearer, createTestApp, createUser, personas, publishedCourse, resetRateLimits, setPaymentMethods, type TestApp } from './helpers';

// Meta & Google page and the events sent to Meta's Conversions API. Meta itself is mocked.
let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let superAdmin: Record<string, string>;
let admin: Record<string, string>;
let marketing: MarketingService;
let meta: jest.SpyInstance;
const TOKEN = 'EAAB-secret-token-1234567890';
const ON = { enabled: true, pixelId: '1234567890123456', accessToken: TOKEN, testEventCode: '', domainCode: '', googleCode: '' };
const FBP = 'fb.1.1596403881668.1116446470';
const FBC = 'fb.1.1554763741205.AbCdEfGhIjKlMnOp';
const api = (path: string) => `/api/v1${path}`;
const idem = () => ({ 'idempotency-key': randomUUID() });
const sha = (v: string) => createHash('sha256').update(v).digest('hex');
const put = (body: object = {}, who = superAdmin) => t.http().put(api('/admin/marketing')).set(who).send({ ...ON, ...body });
const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const sentToMeta = () => meta.mock.calls.map(([url, init]) => ({ url: String(url), body: JSON.parse((init as { body: string }).body) }));
const pay = async (tk: Record<string, string>, courseId: string, price: number, cookie = `_fbp=${FBP}; _fbc=${FBC}`) => {
  const o = await t.http().post(api('/orders')).set(tk).set(idem()).set('cookie', cookie).set('user-agent', 'Phone/1').send({ courseId, expectedPrice: price }).expect(201);
  if (!price) return o.body.id as string;
  const b = await t.http().post(api(`/orders/${o.body.id}/bkash`)).set(tk).set(idem()).send({ payerNumber: '01812345678', transactionId: randomUUID().replace(/-/g, '').slice(0, 10) }).expect(200);
  await t.http().post(api(`/admin/payments/${b.body.payments[0].id}/release`)).set(admin).send({ note: 'ok' }).expect(200);
  return o.body.id as string;
};

beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  marketing = t.app.get(MarketingService);
  admin = bearer(p.token('PLATFORM_ADMIN')!);
  superAdmin = bearer(t.tokenFor(await createUser(t.prisma, 'PLATFORM_ADMIN', { isSuperAdmin: true })));
  await setPaymentMethods(t.prisma, { bkash: { enabled: true, number: '01712345678', accountType: 'PERSONAL', qrUrl: null, instructions: null } });
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetRateLimits(t);
  await withSystem(t.prisma, 'test', (tx) => tx.platformSetting.deleteMany({ where: { key: 'marketing' } }));
  meta = jest.spyOn(global, 'fetch').mockImplementation(async () => answer(200, { events_received: 1 }));
});
afterEach(() => meta.mockRestore());

describe('Meta & Google page', () => {
  it('Super Admin only; off and empty at first', async () => {
    await t.http().get(api('/admin/marketing')).set(admin).expect(404);
    await put({}, admin).expect(404);
    await t.http().post(api('/admin/marketing/test')).set(admin).expect(404);
    expect((await t.http().get(api('/admin/marketing')).set(superAdmin).expect(200)).body).toEqual({ enabled: false, pixelId: '', hasToken: false, testEventCode: '', domainCode: '', googleCode: '' });
  });

  it('saves, never gives the token back, keeps it when left empty, and stores it encrypted', async () => {
    const r = await put({ accessToken: ` ${TOKEN}\n` }).expect(200);
    expect(r.body).toMatchObject({ enabled: true, hasToken: true });
    expect(JSON.stringify(r.body)).not.toContain(TOKEN);
    expect((await put({ accessToken: '' }).expect(200)).body.hasToken).toBe(true);
    const row = await t.prisma.platformSetting.findUniqueOrThrow({ where: { key: 'marketing' } });
    const audit = await t.prisma.auditLog.findMany({ where: { tableName: 'platform_settings', rowId: 'marketing' } });
    expect(audit.length).toBeGreaterThan(0);
    expect(JSON.stringify([row, audit.map((a) => [a.oldValues, a.newValues])])).not.toContain(TOKEN);
    const rows = (await t.http().get(api('/admin/settings')).set(superAdmin).expect(200)).body as { key: string }[];
    expect(rows.map((x) => x.key)).not.toContain('marketing');
  });

  it('accepts whole tags, refuses being on without the id or the token, and bad values', async () => {
    const r = await put({ domainCode: '<meta name="facebook-domain-verification" content="abc123" />', googleCode: 'google-site-verification=x_Y-9' }).expect(200);
    expect(r.body).toMatchObject({ domainCode: 'abc123', googleCode: 'x_Y-9' });
    expect((await put({ pixelId: '' })).body.details.fields).toEqual({ pixelId: 'REQUIRED' });
    expect((await put({ pixelId: 'abc' })).body.details.fields).toEqual({ pixelId: 'INVALID' });
    await withSystem(t.prisma, 'test', (tx) => tx.platformSetting.deleteMany({ where: { key: 'marketing' } }));
    expect((await put({ accessToken: '' })).body.details.fields).toEqual({ accessToken: 'REQUIRED' });
  });

  it('the website sees the pixel only while on, and is told about changes', async () => {
    await put({ googleCode: 'g1' }).expect(200);
    expect((await t.http().get(api('/marketing')).expect(200)).body).toEqual({ origin: 'http://localhost:3000', pixelId: ON.pixelId, domainCode: '', googleCode: 'g1' });
    await put({ enabled: false, googleCode: 'g1' }).expect(200);
    expect((await t.http().get(api('/marketing'))).body).toMatchObject({ pixelId: null, googleCode: 'g1' });
    expect(await t.prisma.outboxEvent.count({ where: { eventType: 'SITE_PAGE_PUBLISHED', aggregateId: 'marketing' } })).toBeGreaterThan(0);
  });

  it('test event: needs the test code; shows Meta’s own words, never the token', async () => {
    await put().expect(200);
    expect((await t.http().post(api('/admin/marketing/test')).set(superAdmin)).body.details.fields).toEqual({ testEventCode: 'REQUIRED' });
    await put({ testEventCode: 'TEST123' }).expect(200);
    meta.mockClear();
    expect((await t.http().post(api('/admin/marketing/test')).set(superAdmin).expect(200)).body).toEqual({ sent: true, error: null });
    expect(sentToMeta()[0].body).toMatchObject({ test_event_code: 'TEST123', data: [{ event_name: 'PageView', action_source: 'website' }] });
    meta.mockImplementation(async () => answer(400, { error: { message: `Bad token ${TOKEN}`, error_user_msg: null } }));
    expect((await t.http().post(api('/admin/marketing/test')).set(superAdmin).expect(200)).body).toEqual({ sent: false, error: 'Bad token ***' });
  });
});

describe('events', () => {
  it('approved payment → Purchase with the amount and the visitor’s details, hashed where Meta asks for it', async () => {
    await put().expect(200);
    const c = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 1000 });
    const u = await createUser(t.prisma, 'STUDENT', { phone: '+8801712345678' });
    const id = await pay(bearer(t.tokenFor(u)), c.course.id, 1000);
    meta.mockClear();
    expect(await marketing.orderPaid(id)).toBe('sent');
    const [{ url, body }] = sentToMeta();
    expect(url).toBe(`https://graph.facebook.com/v27.0/${ON.pixelId}/events`);
    expect(body.access_token).toBe(TOKEN);
    expect(body).not.toHaveProperty('test_event_code');
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).toMatchObject({
      event_name: 'Purchase', event_id: `purchase-${id}`, action_source: 'website', event_source_url: expect.stringMatching(/^http:\/\/localhost:3000\/en\/checkout\//),
      user_data: { em: [sha(u.email.toLowerCase())], ph: [sha('8801712345678')], external_id: [sha(u.id)], fbp: FBP, fbc: FBC, client_user_agent: 'Phone/1' },
      custom_data: { value: 1000, currency: 'BDT', content_ids: [c.course.id], content_type: 'product' },
    });
    expect(Math.abs(body.data[0].event_time - Date.now() / 1000)).toBeLessThan(60);
  });

  it('free course → Lead; forged cookies are dropped; an ad click is found again without the pixel’s cookie', async () => {
    await put().expect(200);
    const c = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 0 });
    const u = await createUser(t.prisma, 'STUDENT');
    const touch = await withSystem(t.prisma, 'test', (tx) => tx.attributionTouch.create({ data: { anonymousId: randomUUID(), userId: u.id, fbclid: 'CLICK1', landingPath: '/' } }));
    const id = await pay(bearer(t.tokenFor(u)), c.course.id, 0, '_fbp=<script>; _fbc=nope');
    meta.mockClear();
    expect(await marketing.orderPaid(id)).toBe('sent');
    const e = sentToMeta()[0].body.data[0];
    expect(e).toMatchObject({ event_name: 'Lead', event_id: `lead-${id}`, user_data: { fbc: `fb.1.${touch.occurredAt.getTime()}.CLICK1` } });
    expect(e.user_data).not.toHaveProperty('fbp');
  });

  it('new account → CompleteRegistration; contact form → Lead with the browser’s event id', async () => {
    await put().expect(200);
    const email = `New-${randomUUID().slice(0, 8)}@Test.bd`;
    const r = await t.http().post(api('/auth/register')).set('cookie', `_fbp=${FBP}`).send({ email, password: 'a-long-Passw0rd-77', fullName: 'New Student' }).expect(201);
    const eventId = randomUUID();
    await t.http().post(api('/contact')).send({ name: 'A', phone: '01712-345678', message: 'hi', eventId }).expect(204);
    const m = await t.prisma.contactMessage.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    expect(await t.prisma.outboxEvent.count({ where: { eventType: 'CONTACT_RECEIVED', aggregateId: m.id } })).toBe(1);
    meta.mockClear();
    expect([await marketing.registered(r.body.user.id), await marketing.contacted(m.id)]).toEqual(['sent', 'sent']);
    const [reg, lead] = sentToMeta().map((x) => x.body.data[0]);
    expect(reg).toMatchObject({ event_name: 'CompleteRegistration', event_id: `reg-${r.body.user.id}`, user_data: { em: [sha(email.toLowerCase())], fbp: FBP } });
    expect(lead).toMatchObject({ event_name: 'Lead', event_id: eventId, user_data: { ph: [sha('8801712345678')] } });
  });

  it('off → nothing is sent or remembered; Meta’s refusal is retried without showing the token; old orders are skipped', async () => {
    const c = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 0 });
    const u = await createUser(t.prisma, 'STUDENT');
    const id = await pay(bearer(t.tokenFor(u)), c.course.id, 0);
    expect(await marketing.orderPaid(id)).toBe('off');
    expect(await t.app.get(RedisService).client.exists(`meta:${id}`)).toBe(0);
    expect(meta).not.toHaveBeenCalled();
    await put().expect(200);
    meta.mockImplementation(async () => answer(400, { error: { message: `Bad token ${TOKEN}` } }));
    await expect(marketing.orderPaid(id)).rejects.toThrow('Meta 400: Bad token ***');
    const clock = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 86400_000);
    expect(await marketing.orderPaid(id).finally(() => clock.mockRestore())).toBe('too-old');
  });

  it('Redis down → signing up still works', async () => {
    await put().expect(200);
    const set = jest.spyOn(t.app.get(RedisService).client, 'set').mockRejectedValue(new Error('down'));
    await t.http().post(api('/contact')).send({ name: 'A', email: 'a@b.bd', message: 'hi' }).expect(204);
    set.mockRestore();
  });
});
