import { withSystem } from '@shikhi/db';
import { randomUUID } from 'node:crypto';
import { OpsService } from '../src/modules/ops/ops.service';
import { StubPaymentGateway } from '../src/ports/payment-gateway';
import { bearer, createTestApp, createUser, expectMatrix, personas, publishedCourse, resetRateLimits, type TestApp } from './helpers';

let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let c: Awaited<ReturnType<typeof publishedCourse>>;
let A: Record<string, string>;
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
const hidden = { anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 404, COURSE_ADMIN: 404 };

async function buyAndPay(courseId = c.course.id, extra: { riskLevel?: number } = {}) {
  const u = await createUser(t.prisma, 'STUDENT');
  const tk = bearer(t.tokenFor(u));
  const o = (await t.http().post(api('/orders')).set(tk).set(idem()).send({ courseId, expectedPrice: 1000 })).body;
  const pay = (await t.http().post(api(`/orders/${o.id}/pay`)).set(tk).set(idem())).body;
  await t.http().post(api('/payments/sslcommerz/ipn')).type('form').send({ tran_id: pay.tranId, val_id: StubPaymentGateway.valId({ tranId: pay.tranId, amount: '1000.00', ...extra }), amount: '1000.00', currency: 'BDT', status: 'VALID' }).expect(200);
  return { u, tk, order: o, paymentId: pay.paymentId as string };
}

describe('course control (A-03, T-07)', () => {
  it('lists and shows any course; reassigns the course admin (old admin stays a teacher)', async () => {
    await expectMatrix(t, p.token, 'get', api('/admin/courses'), { ...hidden, PLATFORM_ADMIN: 200 });
    expect((await t.http().get(api(`/admin/courses?status=DRAFT&q=${encodeURIComponent(p.course.slug)}`)).set(A)).body.items.map((x: { id: string }) => x.id)).toContain(p.course.id);
    const next = await createUser(t.prisma, 'TEACHER');
    expect((await t.http().put(api(`/admin/courses/${p.course.id}/admin`)).set(A).send({ userId: p.users.STUDENT.id, reason: 'x' })).body.code).toBe('INVALID_COURSE_ADMIN');
    const r = await t.http().put(api(`/admin/courses/${p.course.id}/admin`)).set(A).send({ userId: next.id, reason: 'handover' });
    expect(r.body.courseAdmin.id).toBe(next.id);
    expect(r.body.teachers.filter((x: { status: string }) => x.status === 'ACTIVE').map((x: { userId: string }) => x.userId)).toEqual(expect.arrayContaining([next.id, p.users.COURSE_ADMIN.id]));
    expect((await t.http().get(api(`/courses/${p.course.id}/coupons`)).set(bearer(t.tokenFor(next)))).status).toBe(200); // new admin rights at once
    expect((await t.http().get(api(`/courses/${p.course.id}/coupons`)).set(bearer(p.token('COURSE_ADMIN')!))).status).toBe(404);
    await t.http().put(api(`/admin/courses/${p.course.id}/admin`)).set(A).send({ userId: p.users.COURSE_ADMIN.id, reason: 'back' }).expect(200);
  });

  it('restores exactly the deleted batch; only from its root', async () => {
    const ch = (await t.http().post(api('/nodes')).set(c.tk).send({ courseId: c.course.id, parentId: null, nodeType: 'CHAPTER', title: 'Old', sortKey: `z${Date.now()}` })).body;
    const l = (await t.http().post(api('/nodes')).set(c.tk).send({ courseId: c.course.id, parentId: ch.id, nodeType: 'LESSON', title: 'L', sortKey: 'a0' })).body;
    await t.http().delete(api(`/nodes/${ch.id}`)).set(c.tk).expect(200);
    const batches = (await t.http().get(api(`/admin/deleted?courseId=${c.course.id}`)).set(A)).body;
    expect(batches.find((b: { id: string }) => b.id === ch.id)).toMatchObject({ count: 2, courseId: c.course.id });
    expect((await t.http().post(api(`/admin/nodes/${l.id}/restore`)).set(A).send({ reason: 'oops' })).body.code).toBe('NOT_BATCH_ROOT');
    expect((await t.http().post(api(`/admin/nodes/${ch.id}/restore`)).set(c.tk).send({ reason: 'x' })).status).toBe(404); // teachers can't restore
    await t.http().post(api(`/admin/nodes/${ch.id}/restore`)).set(A).send({ reason: 'teacher asked' }).expect(200);
    const tree = (await t.http().get(api(`/courses/${c.course.id}/nodes`)).set(c.tk)).body;
    expect(tree.find((x: { id: string }) => x.id === ch.id).children.map((x: { id: string }) => x.id)).toEqual([l.id]);
  });
});

describe('manual access (A-04) and course students (T-09)', () => {
  it('grant, revoke, re-grant; the DB decides access', async () => {
    const s = await createUser(t.prisma, 'STUDENT');
    const st = bearer(t.tokenFor(s));
    const g = await t.http().post(api('/admin/enrollments')).set(A).send({ userId: s.id, courseId: c.course.id, reason: 'scholarship' });
    expect(g.body).toMatchObject({ status: 'ACTIVE', source: 'MANUAL_GRANT', grantReason: 'scholarship' });
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`)).set(st)).status).toBe(200);
    expect((await t.http().post(api('/admin/enrollments')).set(A).send({ userId: s.id, courseId: c.course.id, reason: 'again' })).body.code).toBe('ALREADY_ENROLLED');
    expect((await t.http().post(api(`/admin/enrollments/${g.body.id}/revoke`)).set(A).send({ reason: 'ended' })).body.status).toBe('REVOKED');
    expect((await t.http().get(api(`/nodes/${c.pdfLesson.id}`)).set(st)).body.code).toBe('NOT_ENROLLED');
    expect((await t.http().post(api('/admin/enrollments')).set(A).send({ userId: s.id, courseId: c.course.id, reason: 'back' })).body).toMatchObject({ id: g.body.id, status: 'ACTIVE' });
    expect((await t.http().get(api(`/admin/enrollments?userId=${s.id}`)).set(A)).body.total).toBe(1);
    const students = (await t.http().get(api(`/courses/${c.course.id}/enrollments`)).set(c.tk)).body;
    expect(students.summary.students).toBeGreaterThanOrEqual(1);
    expect(students.items[0]).toEqual(expect.objectContaining({ studentName: expect.any(String), progressPercent: expect.any(Number) }));
    expect(JSON.stringify(students)).not.toContain('@'); // names only, no emails (Brief Q20)
    await expectMatrix(t, p.token, 'get', api(`/courses/${p.course.id}/enrollments`), { anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 200, COURSE_ADMIN: 200, PLATFORM_ADMIN: 404 });
  });
});

describe('orders, payment review, coupons (A-05, A-06)', () => {
  it('order detail shows attempts, ledger and raw gateway messages', async () => {
    const { order } = await buyAndPay();
    const list = (await t.http().get(api(`/admin/orders?q=${order.orderNo}`)).set(A)).body;
    expect(list.items).toEqual([expect.objectContaining({ id: order.id, status: 'PAID', paymentStatus: 'VALIDATED' })]);
    const d = (await t.http().get(api(`/admin/orders/${order.id}`)).set(A)).body;
    expect(d.ledger.map((l: { txnType: string }) => l.txnType)).toEqual(expect.arrayContaining(['PAYMENT_CAPTURED', 'GATEWAY_FEE']));
    expect(d.gatewayEvents.map((g: { eventType: string }) => g.eventType)).toEqual(expect.arrayContaining(['INIT_REQUEST', 'IPN', 'VALIDATION_RESPONSE']));
    await expectMatrix(t, p.token, 'get', api(`/admin/orders/${order.id}`), { ...hidden, PLATFORM_ADMIN: 200 });
  });

  it('risky payments wait in the review queue; release pays, refuse keeps the money owed back', async () => {
    const held = await buyAndPay(c.course.id, { riskLevel: 1 });
    const queue = (await t.http().get(api('/admin/payments?tab=review&pageSize=100')).set(A)).body;
    expect(queue.items.find((x: { id: string }) => x.id === held.paymentId)).toMatchObject({ status: 'ON_HOLD', riskLevel: 1 });
    await t.http().post(api(`/admin/payments/${held.paymentId}/release`)).set(A).send({ note: 'called the student' }).expect(200);
    expect((await t.http().get(api(`/orders/${held.order.id}`)).set(held.tk)).body).toMatchObject({ status: 'PAID', enrolled: true });
    const refused = await buyAndPay(c.course.id, { riskLevel: 1 });
    await t.http().post(api(`/admin/payments/${refused.paymentId}/refuse`)).set(A).send({ note: 'stolen card' }).expect(200);
    expect((await t.prisma.payment.findUniqueOrThrow({ where: { id: refused.paymentId } })).status).toBe('REJECTED');
    expect((await t.http().get(api(`/orders/${refused.order.id}`)).set(refused.tk)).body.enrolled).toBe(false);
    expect((await t.http().post(api(`/admin/payments/${refused.paymentId}/release`)).set(A).send({ note: 'x' })).body.code).toBe('PAYMENT_FINAL');
  });

  it('platform coupons work on any course', async () => {
    const code = `ALL${randomUUID().slice(0, 6).toUpperCase()}`;
    const r = await t.http().post(api('/admin/coupons')).set(A).send({ code, discountType: 'FIXED', discountValue: 100 });
    expect(r.body).toMatchObject({ code, courseId: null });
    const s = await createUser(t.prisma, 'STUDENT');
    expect((await t.http().post(api('/coupons/check')).set(bearer(t.tokenFor(s))).send({ courseId: c.course.id, code })).body.totalAmount).toBe('900.00');
    expect((await t.http().get(api('/admin/coupons?courseId=platform&pageSize=100')).set(A)).body.items.map((x: { code: string }) => x.code)).toContain(code);
    expect((await t.http().patch(api(`/admin/coupons/${r.body.id}`)).set(A).send({ isActive: false })).body.isActive).toBe(false);
    expect((await t.http().post(api('/admin/coupons')).set(bearer(p.token('COURSE_ADMIN')!)).send({ code: 'X1X', discountType: 'FIXED', discountValue: 1 })).status).toBe(404);
  });
});

describe('revenue shares, earnings, payouts, ledger (A-08)', () => {
  it('a sale credits the share in force; payouts never exceed the balance; the ledger reconciles', async () => {
    const course = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 1000 });
    const teacher = p.users.COURSE_ADMIN.id;
    expect((await t.http().post(api('/admin/revenue-shares')).set(A).send({ courseId: course.course.id, teacherId: teacher, sharePercent: 101 })).body.details.fields.sharePercent).toBe('INVALID');
    expect((await t.http().post(api('/admin/revenue-shares')).set(A).send({ courseId: course.course.id, teacherId: p.users.STUDENT.id, sharePercent: 10 })).body.code).toBe('REVENUE_SHARE_NOT_A_TEACHER');
    const shares = (await t.http().post(api('/admin/revenue-shares')).set(A).send({ courseId: course.course.id, teacherId: teacher, sharePercent: 70, effectiveFrom: new Date(Date.now() - 60_000).toISOString() })).body;
    expect(shares).toEqual([expect.objectContaining({ teacherId: teacher, sharePercent: '70.00', current: true })]);
    const before = (await t.http().get(api(`/admin/payouts/teachers/${teacher}`)).set(A)).body;
    await buyAndPay(course.course.id);
    const after = (await t.http().get(api(`/admin/payouts/teachers/${teacher}`)).set(A)).body;
    expect(Number(after.earned) - Number(before.earned)).toBe(700);
    const balance = Number(after.balance);
    expect((await t.http().post(api('/admin/payouts')).set(A).set(idem()).send({ teacherId: teacher, amount: balance + 1, method: 'BKASH' })).body.code).toBe('PAYOUT_EXCEEDS_BALANCE');
    const payout = (await t.http().post(api('/admin/payouts')).set(A).set(idem()).send({ teacherId: teacher, amount: 500, method: 'BKASH', reference: 'BK-123' })).body;
    expect(payout).toMatchObject({ amount: '500.00', status: 'PAID' });
    expect(Number((await t.http().get(api(`/admin/payouts/teachers/${teacher}`)).set(A)).body.balance)).toBe(balance - 500);
    await t.http().post(api(`/admin/payouts/${payout.id}/cancel`)).set(A).send({ reason: 'wrong number' }).expect(200);
    expect(Number((await t.http().get(api(`/admin/payouts/teachers/${teacher}`)).set(A)).body.balance)).toBe(balance);
    await t.http().post(api('/admin/earnings/adjustments')).set(A).send({ teacherId: teacher, courseId: course.course.id, amount: -50, note: 'correction' }).expect(201);
    const mine = (await t.http().get(api('/studio/earnings')).set(bearer(p.token('COURSE_ADMIN')!))).body;
    expect(Number(mine.balance)).toBe(balance - 50);
    expect(mine.earnings[0]).toMatchObject({ entryType: 'ADJUSTMENT', amount: '-50.00' });
    const ledger = (await t.http().get(api('/admin/ledger?pageSize=5')).set(A)).body;
    expect(ledger.reconciliation.every((r: { ok: boolean }) => r.ok)).toBe(true);
    expect(ledger.balances.reduce((s: number, b: { balance: string }) => s + Number(b.balance), 0)).toBeCloseTo(0, 2);
    await expectMatrix(t, p.token, 'get', api('/admin/ledger'), { ...hidden, PLATFORM_ADMIN: 200 });
    expect((await t.http().get(api('/studio/earnings')).set(bearer(p.token('STUDENT')!))).status).toBe(404);
  });
});

describe('audit (CA-04, X-08)', () => {
  it('course history for the course admin; user history and the full log for admins', async () => {
    const h = (await t.http().get(api(`/courses/${c.course.id}/history?pageSize=100`)).set(c.tk)).body;
    expect(h.total).toBeGreaterThan(5);
    expect(h.items.map((x: { action: string }) => x.action)).toEqual(expect.arrayContaining(['COURSE_PUBLISHED', 'LESSON_PUBLISHED']));
    expect(h.items.find((x: { action: string }) => x.action === 'COURSE_PUBLISHED')).toMatchObject({ actorType: 'USER', actorUserId: p.users.COURSE_ADMIN.id, actorName: p.users.COURSE_ADMIN.fullName });
    await expectMatrix(t, p.token, 'get', api(`/courses/${p.course.id}/history`), { anon: 401, STUDENT: 404, TEACHER: 404, COURSE_TEACHER: 404, COURSE_ADMIN: 200, PLATFORM_ADMIN: 200 });
    const s = await createUser(t.prisma, 'STUDENT');
    await t.http().post(api(`/admin/users/${s.id}/suspend`)).set(A).send({ reason: 'spam' }).expect(200);
    const uh = (await t.http().get(api(`/admin/users/${s.id}/history`)).set(A)).body;
    expect(uh.items[0]).toMatchObject({ table: 'users', action: 'USER_SUSPENDED', reason: 'spam' });
    expect((await t.http().get(api('/admin/audit?action=USER_SUSPENDED&pageSize=1')).set(A)).body.items).toHaveLength(1);
  });
});

describe('ops (W3-22, W3-24, W3-25, night jobs)', () => {
  it('settings within bounds only, with a reason', async () => {
    expect((await t.http().get(api('/admin/settings')).set(A)).body.find((x: { key: string }) => x.key === 'refund_window_days')).toMatchObject({ value: 7, editable: true });
    expect((await t.http().patch(api('/admin/settings/refund_window_days')).set(A).send({ value: 99, reason: 'x' })).body.code).toBe('VALIDATION_FAILED');
    expect((await t.http().patch(api('/admin/settings/no_such')).set(A).send({ value: 1, reason: 'x' })).status).toBe(404);
    expect((await t.http().patch(api('/admin/settings/refund_window_days')).set(A).send({ value: 8, reason: 'holiday' })).body.value).toBe(8);
    await t.http().patch(api('/admin/settings/refund_window_days')).set(A).send({ value: 7, reason: 'back' }).expect(200);
  });

  it('jobs, monitoring and night jobs', async () => {
    const jobs = (await t.http().get(api('/admin/jobs')).set(A)).body;
    expect(jobs.queues.map((q: { name: string }) => q.name)).toEqual(['email', 'payments', 'media', 'analytics', 'maintenance', 'meta']);
    expect(jobs.outbox).toEqual(expect.objectContaining({ pending: expect.any(Number) }));
    for (const m of ['sharing', 'sign-ins', 'emails']) expect((await t.http().get(api(`/admin/monitoring/${m}`)).set(A)).status).toBe(200);
    const ops = t.app.get(OpsService);
    expect((await ops.ledgerCheck()).ok).toBe(true);
    expect((await t.http().get(api('/admin/jobs')).set(A)).body.lastLedgerCheck.ok).toBe(true);
    expect(await ops.backup()).toEqual({ skipped: 'BACKUP_BUCKET not set' });
    const old = await withSystem(t.prisma, 'test', (tx) => tx.authEvent.create({ data: { eventType: 'LOGIN_FAILED', success: false, createdAt: new Date(Date.now() - 400 * 86400_000) } }));
    const fresh = await withSystem(t.prisma, 'test', (tx) => tx.authEvent.create({ data: { eventType: 'LOGIN_FAILED', success: false } }));
    expect((await ops.purgeLogs()).auth_events).toBeGreaterThanOrEqual(1);
    expect(await t.prisma.authEvent.count({ where: { id: { in: [old.id, fresh.id] } } })).toBe(1);
    await expectMatrix(t, p.token, 'get', api('/admin/jobs'), { ...hidden, PLATFORM_ADMIN: 200 });
  });
});
