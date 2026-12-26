import { randomUUID } from 'node:crypto';
import { AuthEmails } from '../src/modules/auth/auth-emails';
import { CommerceEmails } from '../src/modules/commerce/commerce-emails';
import { bearer, createTestApp, createUser, doc, refreshCookie, resetRateLimits, type TestApp } from './helpers';

// Final verification (prompt §Final): the three journeys end to end through the real API, MySQL, Redis, S3 and SMTP.
const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';
let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const api = (p: string) => `/api/v1${p}`;
const idem = () => ({ 'idempotency-key': randomUUID() });
async function mailTo(to: string) {
  for (let i = 0; i < 30; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json()) as { messages: { ID: string }[] };
    if (list.messages.length) return (await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json()) as { Subject: string; Text: string };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no mail to ${to}`);
}
/** Runs the outbox jobs the worker would run (handlers are the same code). */
async function deliver(aggregateId: string, eventType: string) {
  const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId, eventType }, orderBy: { id: 'desc' } });
  const job = { outboxId: String(ev.id), aggregateId, payload: ev.payload as Record<string, unknown> };
  if (eventType === 'TEACHER_CREATED') return t.app.get(AuthEmails).teacherWelcome(job);
  if (eventType === 'USER_REGISTERED') return t.app.get(AuthEmails).verifyEmail(job);
  if (eventType === 'ORDER_PAID') return t.app.get(CommerceEmails).receipt(job);
  if (eventType === 'REFUND_COMPLETED') return t.app.get(CommerceEmails).refund(job);
}

it('teacher → student → admin: build and publish, sign up from an ad, verify, buy, learn, quiz, refund', async () => {
  // ---- Admin creates a teacher (A-01); the teacher changes the temporary password at first login (T-01).
  const admin = await createUser(t.prisma, 'PLATFORM_ADMIN');
  const A = bearer(t.tokenFor(admin));
  const tEmail = `teacher-${randomUUID().slice(0, 8)}@test.bd`;
  const created = (await t.http().post(api('/admin/teachers')).set(A).send({ email: tEmail, fullName: 'তানভীর হাসান', sendWelcome: true })).body;
  await deliver(created.user.id, 'TEACHER_CREATED');
  expect((await mailTo(tEmail)).Subject).toContain('Welcome');
  const first = (await t.http().post(api('/auth/login')).send({ email: tEmail, password: created.tempPassword })).body;
  expect(first.user.mustChangePassword).toBe(true);
  const T = bearer((await t.http().post(api('/auth/change-password')).set(bearer(first.accessToken)).send({ currentPassword: created.tempPassword, newPassword: 'teacher secret 2026' })).body.accessToken);

  // ---- Teacher builds and publishes a course (T-02…T-08, CA-02, CA-03).
  const course = (await t.http().post(api('/courses')).set(T).send({ title: `Journey ${randomUUID().slice(0, 6)}`, language: 'en', overview: doc('কোর্স পরিচিতি') })).body;
  const ch = (await t.http().post(api('/nodes')).set(T).send({ courseId: course.id, parentId: null, nodeType: 'CHAPTER', title: 'অধ্যায় ১', sortKey: 'a0' })).body;
  const lesson = (await t.http().post(api('/nodes')).set(T).send({ courseId: course.id, parentId: ch.id, nodeType: 'LESSON', title: 'x', sortKey: 'a0' })).body;
  const quizNode = (await t.http().post(api('/nodes')).set(T).send({ courseId: course.id, parentId: ch.id, nodeType: 'QUIZ', title: 'যাচাই', sortKey: 'a1' })).body;
  await t.http().post(api(`/nodes/${lesson.id}/draft`)).set(T).send({ title: 'প্রথম পাঠ', contentKind: 'TEXT', body: doc('শুরু') }).expect(200);
  await t.http().post(api(`/quizzes/${quizNode.quizId}/questions`)).set(T).send({ questionType: 'TRUE_FALSE', prompt: doc('২+২=৪?'), sortKey: 'a0', options: [{ label: 'সত্য', isCorrect: true, sortKey: 'a0' }, { label: 'মিথ্যা', isCorrect: false, sortKey: 'a1' }] }).expect(201);
  for (const id of [lesson.id, quizNode.id, ch.id]) await t.http().post(api(`/nodes/${id}/publish`)).set(T).expect(200);
  // Teachers start without the pricing permission, so the admin sets the price (D-057).
  await t.http().patch(api(`/courses/${course.id}`)).set(A).send({ lockVersion: course.lockVersion, price: 1500 }).expect(200);
  await t.http().post(api(`/courses/${course.id}/publish`)).set(T).expect(200);
  expect((await t.http().get(api(`/courses/${course.slug}`))).body).toMatchObject({ price: '1500.00', status: 'PUBLISHED' });

  // ---- Student arrives from a Facebook ad, signs up, verifies by email (X-06, V-05, X-07).
  const anonId = randomUUID();
  await t.http().post(api('/analytics/touch')).send({ anonId, utmSource: 'facebook', utmCampaign: 'launch', landingPath: `/bn/courses/${course.slug}` }).expect(204);
  const sEmail = `student-${randomUUID().slice(0, 8)}@test.bd`;
  const reg = await t.http().post(api('/auth/register')).send({ email: sEmail, password: 'student secret 2026', fullName: 'আয়েশা', anonId });
  const S = bearer(reg.body.accessToken);
  expect((await t.http().post(api('/orders')).set(S).set(idem()).send({ courseId: course.id, expectedPrice: 1500 })).body.code).toBe('EMAIL_NOT_VERIFIED');
  await deliver(reg.body.user.id, 'USER_REGISTERED');
  const token = /token=([A-Za-z0-9_-]+)/.exec((await mailTo(sEmail)).Text)![1];
  await t.http().post(api('/auth/verify-email')).send({ token }).expect(200);

  // ---- Buys through the gateway's hosted page (stub): Pay posts the success form; the server validates (S-02, X-01, X-02).
  const order = (await t.http().post(api('/orders')).set(S).set(idem()).send({ courseId: course.id, expectedPrice: 1500 })).body;
  const pay = (await t.http().post(api(`/orders/${order.id}/pay`)).set(S).set(idem())).body;
  const page = (await t.http().get(new URL(pay.gatewayUrl).pathname + new URL(pay.gatewayUrl).search)).text;
  const fields = Object.fromEntries([...page.split('<form')[1].matchAll(/name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  const back = await t.http().post(api('/payments/sslcommerz/success')).type('form').send(fields);
  expect(back.headers.location).toBe(`http://localhost:3000/en/checkout/result?order=${order.id}`);
  expect((await t.http().get(api(`/orders/${order.id}`)).set(S)).body).toMatchObject({ status: 'PAID', enrolled: true });
  await deliver(order.id, 'ORDER_PAID');
  expect((await mailTo(sEmail)).Subject).toContain('receipt');

  // ---- Learns and takes the quiz (S-03…S-06).
  expect((await t.http().get(api(`/nodes/${lesson.id}`)).set(S)).body.revision.title).toBe('প্রথম পাঠ');
  expect((await t.http().put(api(`/me/progress/${lesson.id}`)).set(S).send({ completed: true })).body.coursePercent).toBe(100);
  const attempt = (await t.http().post(api(`/quizzes/${quizNode.quizId}/attempts`)).set(S)).body;
  const q = attempt.questions[0];
  await t.http().put(api(`/attempts/${attempt.id}/answers`)).set(S).send({ answers: [{ questionId: q.id, selectedOptionIds: [q.options.find((o: { label: string }) => o.label === 'সত্য').id] }] }).expect(204);
  expect((await t.http().post(api(`/attempts/${attempt.id}/submit`)).set(S)).body.result).toMatchObject({ scorePercent: '100.00', passed: true });
  const mine = (await t.http().get(api('/me/courses')).set(S)).body;
  expect(mine[0]).toMatchObject({ courseId: course.id, progressPercent: 100, completedAt: expect.any(String) });
  const orders = (await t.http().get(api('/me/orders')).set(S)).body;
  expect(orders.items[0]).toMatchObject({ id: order.id, status: 'PAID', paymentStatus: 'VALIDATED' }); // S-07

  // ---- Admin refunds in full by bKash; access ends; the student is told (A-06).
  const refund = (await t.http().post(api('/admin/refunds')).set(A).set(idem()).send({ orderId: order.id, amount: 1500, reason: 'requested within 7 days', method: 'MANUAL', externalReference: 'BKASH-TRX-JOURNEY' })).body;
  expect(refund).toMatchObject({ status: 'COMPLETED', orderStatus: 'REFUNDED', revokeAccess: true });
  expect((await t.http().get(api(`/nodes/${lesson.id}`)).set(S)).body.code).toBe('NOT_ENROLLED');
  await deliver(refund.id, 'REFUND_COMPLETED');
  expect((await mailTo(sEmail)).Subject).toContain('refund');

  // ---- Attribution and history kept the whole story (X-06, X-08, #4).
  const u = await t.prisma.user.findUniqueOrThrow({ where: { id: reg.body.user.id }, include: { signupTouch: true } });
  expect(u.signupTouch?.channel).toBe('FACEBOOK');
  expect((await t.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).attributionTouchId).toBe(u.signupTouchId);
  const history = (await t.http().get(api(`/courses/${course.id}/history?pageSize=100`)).set(T)).body;
  expect(history.items.map((h: { action: string }) => h.action)).toEqual(expect.arrayContaining(['COURSE_CREATED', 'LESSON_PUBLISHED', 'COURSE_PRICE_CHANGED', 'COURSE_PUBLISHED']));
  // Logout ends the session.
  const login = await t.http().post(api('/auth/login')).send({ email: sEmail, password: 'student secret 2026' });
  await t.http().post(api('/auth/logout')).set('cookie', `shikhi_rt=${encodeURIComponent(refreshCookie(login)!.value)}`).expect(204);
});
