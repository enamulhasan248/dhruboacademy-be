import { randomUUID } from 'node:crypto';
import { RollupService, dhakaToday } from '../src/modules/analytics/rollup.service';
import { StubPaymentGateway } from '../src/ports/payment-gateway';
import { withSystem } from '@shikhi/db';
import { bearer, createTestApp, personas, publishedCourse, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let c: Awaited<ReturnType<typeof publishedCourse>>;
let A: Record<string, string>;
const campaign = `cmp-${randomUUID().slice(0, 8)}`;
const UA = 'Mozilla/5.0 (Windows NT 10.0) Chrome/130';
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  c = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 1000 });
  A = bearer(p.token('PLATFORM_ADMIN')!);
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const api = (path: string) => `/api/v1${path}`;
const idem = () => ({ 'idempotency-key': randomUUID() });
const events = (anonId: string, list: object[], ua = UA) => t.http().post(api('/analytics/events')).set('user-agent', ua).send({ events: list.map((e) => ({ eventUid: randomUUID(), anonId, ...e })) });

describe('event collection (#2, #3)', () => {
  it('stores events with server time; drops bots; clamps; de-duplicates by event_uid', async () => {
    const anon = randomUUID();
    const uid = randomUUID();
    const batch = [{ eventUid: uid, anonId: anon, name: 'page_view', courseId: p.course.id, pagePath: `/en/courses/${p.course.slug}`, occurredAt: '2001-01-01T00:00:00Z' }];
    expect((await t.http().post(api('/analytics/events')).set('user-agent', UA).send({ events: batch })).body).toEqual({ accepted: 1 });
    expect((await t.http().post(api('/analytics/events')).set('user-agent', UA).send({ events: batch })).body).toEqual({ accepted: 0 });
    expect((await events(anon, [{ name: 'page_view' }], 'Googlebot/2.1')).body).toEqual({ accepted: 0 });
    await events(anon, [{ name: 'page_leave', courseId: p.course.id, engagedMs: 86_000_000 }]).expect(202);
    const rows = await t.prisma.analyticsEvent.findMany({ where: { anonymousId: anon }, orderBy: { id: 'asc' } });
    expect(rows.map((r) => r.eventName)).toEqual(['page_view', 'page_leave']);
    expect(Date.now() - rows[0].occurredAt.getTime()).toBeLessThan(60_000); // 2001 clamped to now
    expect(rows[1].engagedMs).toBe(30 * 60_000);
    expect(rows[0].deviceType).toBe('desktop');
    expect((await events(anon, [{ name: 'evil' }])).status).toBe(422);
  });
});

describe('rollup + dashboard (#1–#12)', () => {
  it('turns touches, events, orders and progress into the daily tables the dashboard reads', async () => {
    // A visitor from a campaign views the course for 90 s, signs up, buys; a second payment fails.
    const anon = randomUUID();
    await t.http().post(api('/analytics/touch')).send({ anonId: anon, utmSource: 'facebook', utmCampaign: campaign, landingPath: `/en/courses/${c.course.slug}` }).expect(204);
    await events(anon, [{ name: 'page_view', courseId: c.course.id }, { name: 'page_leave', courseId: c.course.id, engagedMs: 90_000 }]).expect(202);
    const reg = await t.http().post(api('/auth/register')).send({ email: `a-${randomUUID().slice(0, 8)}@test.bd`, password: 'correct horse battery', fullName: 'Buyer', preferredLocale: 'en', anonId: anon });
    const userId = reg.body.user.id;
    await withSystem(t.prisma, 'test', (tx) => tx.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } })); // test shortcut: no email round trip
    const tk = bearer(reg.body.accessToken);
    const o = (await t.http().post(api('/orders')).set(tk).set(idem()).send({ courseId: c.course.id, expectedPrice: 1000 })).body;
    const bad = (await t.http().post(api(`/orders/${o.id}/pay`)).set(tk).set(idem())).body;
    await t.http().post(api('/payments/sslcommerz/fail')).type('form').send({ tran_id: bad.tranId, status: 'FAILED' }).expect(303);
    const good = (await t.http().post(api(`/orders/${o.id}/pay`)).set(tk).set(idem())).body;
    await t.http().post(api('/payments/sslcommerz/ipn')).type('form').send({ tran_id: good.tranId, val_id: StubPaymentGateway.valId({ tranId: good.tranId, amount: '1000.00' }), amount: '1000.00', currency: 'BDT', status: 'VALID' }).expect(200);
    await t.http().put(api(`/me/progress/${c.text.id}`)).set(tk).send({ completed: true }).expect(200);
    await t.http().get(api(`/search?q=zz-${campaign}`)).expect(200); // zero-result search
    // Quiz: one wrong submission (a teacher preview doesn't count).
    const a = (await t.http().post(api(`/quizzes/${c.quizId}/attempts`)).set(tk)).body;
    await t.http().post(api(`/attempts/${a.id}/submit`)).set(tk).expect(200);
    await t.http().post(api(`/quizzes/${c.quizId}/attempts`)).set(c.tk).expect(201);

    const today = dhakaToday();
    await t.app.get(RollupService).rollupDays([today]);
    await t.app.get(RollupService).rollupDays([today]); // re-run is harmless

    const q = `from=${today}&to=${today}`;
    const acq = (await t.http().get(api(`/admin/analytics/acquisition?${q}`)).set(A)).body;
    expect(acq.bySource.find((s: { campaign: string }) => s.campaign === campaign)).toMatchObject({ channel: 'FACEBOOK', visits: 1, uniqueVisitors: 1, signups: 1, checkouts: 1, paidOrders: 1, revenue: '1000.00' }); // #1
    const courses = (await t.http().get(api(`/admin/analytics/courses?${q}&courseId=${c.course.id}`)).set(A)).body;
    const mine = courses.courses.find((x: { courseId: string }) => x.courseId === c.course.id);
    expect(mine.timeOnPage).toEqual({ pageViews: 1, avgEngagedSeconds: 90 }); // #2
    expect(mine.funnel).toMatchObject({ views: 1, signups: 1, checkouts: 1, paid: 1 }); // #3
    expect(courses.chapters[0]).toMatchObject({ title: 'অধ্যায় ১', lessons: 3, started: 1 }); // #7
    expect(courses.quiz.quizzes[0]).toMatchObject({ attempts: 1, passed: 0, passRate: 0 }); // #8 (preview excluded)
    expect(courses.quiz.mostFailedQuestions).toHaveLength(2);
    const sales = (await t.http().get(api(`/admin/analytics/sales?${q}`)).set(A)).body;
    expect(sales.byCourse.find((x: { courseId: string }) => x.courseId === c.course.id)).toMatchObject({ paidOrders: 1, revenue: '1000.00', net: '1000.00' }); // #4
    expect(sales.payments.failed).toBeGreaterThanOrEqual(1); // #6
    expect(sales.repeatPurchase.rate).toEqual(expect.any(Number)); // #10
    const eng = (await t.http().get(api(`/admin/analytics/engagement?${q}`)).set(A)).body;
    expect(eng.weeklyActiveStudents[0].students).toBeGreaterThanOrEqual(1); // #9
    expect(eng.teacherActivity.find((x: { teacherId: string }) => x.teacherId === p.users.COURSE_ADMIN.id).actions.LESSON_PUBLISHED).toBeGreaterThanOrEqual(3); // #11
    expect(eng.searchTerms[0]).toMatchObject({ zeroResultSearches: expect.any(Number) }); // #12 zero-result first
    expect(eng.searchTerms.find((x: { term: string }) => x.term === `zz-${campaign}`)).toMatchObject({ searches: 1, zeroResultSearches: 1 });
    const ov = (await t.http().get(api(`/admin/analytics/overview?${q}`)).set(A)).body;
    expect(ov.current.paidOrders).toBeGreaterThanOrEqual(1);
    expect(ov.computedAt).toEqual(expect.any(String));
  });

  it('ad spend gives cost per acquisition (#5)', async () => {
    const today = dhakaToday();
    const r = await t.http().post(api('/admin/ad-spend')).set(A).send({ spendDate: today, channel: 'FACEBOOK', campaign, amount: 250 });
    expect(r.body).toMatchObject({ amount: '250.00', channel: 'FACEBOOK' });
    expect((await t.http().post(api('/admin/ad-spend')).set(A).send({ spendDate: today, channel: 'FACEBOOK', campaign, amount: 1 })).body.code).toBe('DUPLICATE');
    await t.app.get(RollupService).rollupDays([today]);
    const acq = (await t.http().get(api(`/admin/analytics/acquisition?from=${today}&to=${today}`)).set(A)).body;
    expect(acq.bySource.find((s: { campaign: string }) => s.campaign === campaign)).toMatchObject({ adSpend: '250.00', costPerAcquisition: '250.00' });
    await t.http().patch(api(`/admin/ad-spend/${r.body.id}`)).set(A).send({ amount: 300 }).expect(200);
    await t.http().delete(api(`/admin/ad-spend/${r.body.id}`)).set(A).expect(204);
    expect((await t.http().get(api('/admin/analytics/overview?from=2026-02-30')).set(A)).status).toBe(422);
    expect((await t.http().get(api('/admin/analytics/overview')).set(bearer(p.token('COURSE_ADMIN')!))).status).toBe(404);
  });
});

