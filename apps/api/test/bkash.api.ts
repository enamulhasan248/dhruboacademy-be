import { withSystem } from '@shikhi/db';
import { randomUUID } from 'node:crypto';
import { CommerceEmails } from '../src/modules/commerce/commerce-emails';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { bearer, createTestApp, createUser, personas, publishedCourse, resetRateLimits, setPaymentMethods, type TestApp } from './helpers';

// Payment methods and manual bKash payments (D-059): settings, submission, review, emails.
let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let c: Awaited<ReturnType<typeof publishedCourse>>;
let admin: Record<string, string>;
let superAdmin: Record<string, string>;
const BKASH = { enabled: true, number: '01712345678', accountType: 'PERSONAL', qrUrl: null, instructions: null };
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  c = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 1000 });
  admin = bearer(p.token('PLATFORM_ADMIN')!);
  superAdmin = bearer(t.tokenFor(await createUser(t.prisma, 'PLATFORM_ADMIN', { isSuperAdmin: true })));
});
afterAll(() => t.close());
beforeEach(async () => {
  await resetRateLimits(t);
  await setPaymentMethods(t.prisma, { bkash: BKASH });
});

const api = (path: string) => `/api/v1${path}`;
const idem = () => ({ 'idempotency-key': randomUUID() });
const trx = () => randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
const buyer = async () => {
  const u = await createUser(t.prisma, 'STUDENT');
  return { u, tk: bearer(t.tokenFor(u)) };
};
const order = (tk: Record<string, string>) => t.http().post(api('/orders')).set(tk).set(idem()).send({ courseId: c.course.id, expectedPrice: 1000 });
const send = (tk: Record<string, string>, orderId: string, transactionId: string, payerNumber = '01812345678') => t.http().post(api(`/orders/${orderId}/bkash`)).set(tk).set(idem()).send({ payerNumber, transactionId });
const decide = (id: string, d: 'release' | 'refuse', note = 'checked', who = admin) => t.http().post(api(`/admin/payments/${id}/${d}`)).set(who).send({ note });
const waiting = async () => {
  const b = await buyer();
  const o = (await order(b.tk)).body;
  const id = trx();
  const r = await send(b.tk, o.id, id).expect(200);
  return { ...b, orderId: o.id as string, trx: id, paymentId: r.body.payments[0].id as string, view: r.body };
};

describe('payment methods (Super Admin)', () => {
  const put = (body: object, who = superAdmin) => t.http().put(api('/admin/payment-methods/bkash')).set(who).send({ ...BKASH, ...body });

  it('only the Super Admin sees or changes them', async () => {
    await t.http().get(api('/admin/payment-methods')).set(admin).expect(404);
    await put({}, admin).expect(404);
    expect((await t.http().get(api('/admin/payment-methods')).set(superAdmin).expect(200)).body).toEqual({ bkash: BKASH, sslcommerz: { enabled: false, connected: false } });
  });

  it('saves the number (any way of typing it), QR code and steps; checkout shows them only while on', async () => {
    const qrUrl = `http://localhost:4000/api/v1/media/${randomUUID()}/public`;
    const saved = await put({ number: '+880 1912-345678', qrUrl, accountType: 'MERCHANT', instructions: ' Use counter 1 ' }).expect(200);
    expect(saved.body.bkash).toEqual({ enabled: true, number: '01912345678', accountType: 'MERCHANT', qrUrl, instructions: 'Use counter 1' });
    const { tk } = await buyer();
    expect((await t.http().get(api('/payment-methods')).set(tk).expect(200)).body).toEqual({ bkash: { number: '01912345678', accountType: 'MERCHANT', qrUrl, instructions: 'Use counter 1' }, sslcommerz: false });
    await put({ enabled: false, number: '' }).expect(200);
    expect((await t.http().get(api('/payment-methods')).set(tk)).body).toEqual({ bkash: null, sslcommerz: false });
  });

  it('refuses being on without a number, bad numbers and images from elsewhere; stays out of Platform settings', async () => {
    expect((await put({ number: '' })).body.details.fields).toEqual({ number: 'REQUIRED' });
    expect((await put({ number: '0171234' })).body.details.fields).toEqual({ number: 'INVALID' });
    expect((await put({ qrUrl: 'https://evil.example/qr.png' })).body.details.fields).toEqual({ qrUrl: 'IMAGE' });
    const rows = (await t.http().get(api('/admin/settings')).set(superAdmin).expect(200)).body as { key: string }[];
    expect(rows.map((r) => r.key)).not.toContain('payment_methods');
  });
});

describe('manual bKash payment', () => {
  it('submit → review → approve: course opens, sale booked, one approval email', async () => {
    const s = await waiting();
    expect(s.view).toMatchObject({ status: 'PENDING', enrolled: false, payments: [{ method: 'BKASH', status: 'ON_HOLD', payerAccount: '01812345678', transactionId: s.trx }] });
    const queue = (await t.http().get(api('/admin/payments?tab=review&pageSize=100')).set(admin).expect(200)).body.items as { id: string }[];
    expect(queue.find((x) => x.id === s.paymentId)).toMatchObject({ method: 'BKASH', payerAccount: '01812345678', transactionId: s.trx, amount: '1000.00', student: { id: s.u.id, fullName: s.u.fullName, email: s.u.email } });

    await decide(s.paymentId, 'release').expect(200);
    expect((await t.http().get(api(`/orders/${s.orderId}`)).set(s.tk)).body).toMatchObject({ status: 'PAID', enrolled: true, payments: [{ status: 'VALIDATED' }] });
    expect(await t.prisma.transactionLog.count({ where: { orderId: s.orderId, txnType: 'PAYMENT_CAPTURED' } })).toBe(1);
    const mails = t.app.get(CommerceEmails);
    const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: s.orderId, eventType: 'ORDER_PAID' } });
    const job = { outboxId: String(ev.id), aggregateId: s.orderId, payload: {} };
    expect([await mails.receipt(job), await mails.receipt(job)]).toEqual(['sent', 'skipped']);
    expect((await decide(s.paymentId, 'refuse')).body.code).toBe('PAYMENT_FINAL');
  });

  it('reject: no access, no money booked, the student is told why and can send the same id again', async () => {
    const s = await waiting();
    await decide(s.paymentId, 'refuse', 'Only 500 BDT arrived').expect(200);
    expect((await t.http().get(api(`/orders/${s.orderId}`)).set(s.tk)).body).toMatchObject({ status: 'PENDING', enrolled: false, payments: [{ status: 'FAILED', failureReason: 'Only 500 BDT arrived', transactionId: s.trx }] });
    expect(await t.prisma.transactionLog.count({ where: { orderId: s.orderId } })).toBe(0);
    const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: s.paymentId, eventType: 'PAYMENT_REJECTED' } });
    expect(await t.app.get(CommerceEmails).rejected({ outboxId: String(ev.id), aggregateId: s.paymentId, payload: {} })).toBe('sent');
    expect((await decide(s.paymentId, 'release')).body.code).toBe('PAYMENT_FINAL');
    const again = await send(s.tk, s.orderId, s.trx).expect(200);
    await decide(again.body.payments[1].id, 'release').expect(200);
    expect((await t.http().get(api(`/orders/${s.orderId}`)).set(s.tk)).body).toMatchObject({ status: 'PAID', enrolled: true });
  });

  it('a transaction id works once, however it is typed; numbers are cleaned', async () => {
    const s = await waiting();
    const b = await buyer();
    const o = (await order(b.tk)).body;
    expect((await send(b.tk, o.id, ` ${s.trx.toLowerCase()} `)).body.code).toBe('TRANSACTION_ID_USED');
    expect((await send(b.tk, o.id, 'abc')).body.details.fields).toEqual({ transactionId: 'INVALID' });
    expect((await send(b.tk, o.id, trx(), '12345')).body.details.fields).toEqual({ payerNumber: 'INVALID' });
    const ok = await send(b.tk, o.id, trx(), '+৮৮০ ১৭১২-৩৪৫৬৭৮').expect(200);
    expect(ok.body.payments).toMatchObject([{ status: 'ON_HOLD', payerAccount: '01712345678' }]); // refused tries leave nothing
  });

  it('one submission waits at a time, also when two arrive together; others cannot use the order', async () => {
    const b = await buyer();
    const o = (await order(b.tk)).body;
    const both = await Promise.all([send(b.tk, o.id, trx()), send(b.tk, o.id, trx())]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await t.prisma.payment.count({ where: { orderId: o.id } })).toBe(1);
    const other = await buyer();
    await send(other.tk, o.id, trx()).expect(404);
  });

  it('the order stays open past its hour while it waits; checkout returns the same order', async () => {
    const ttl = (value: number) => withSystem(t.prisma, 'test', (tx) => tx.platformSetting.update({ where: { key: 'order_ttl_minutes' }, data: { value } }));
    await ttl(0.05); // 3 seconds
    let s: Awaited<ReturnType<typeof waiting>>;
    try {
      s = await waiting();
    } finally {
      await ttl(60);
    }
    await new Promise((r) => setTimeout(r, 3100));
    await t.app.get(PaymentsService).expireOrders();
    expect((await order(s.tk)).body).toMatchObject({ id: s.orderId, status: 'PENDING' });
    await decide(s.paymentId, 'release').expect(200);
    expect((await t.http().get(api(`/orders/${s.orderId}`)).set(s.tk)).body).toMatchObject({ status: 'PAID', enrolled: true });
  });

  it('a method that is off takes no payment; free checkout never needs one', async () => {
    const b = await buyer();
    const o = (await order(b.tk)).body;
    expect((await t.http().post(api(`/orders/${o.id}/pay`)).set(b.tk).set(idem())).body.code).toBe('PAYMENT_METHOD_UNAVAILABLE'); // SSLCommerz
    await setPaymentMethods(t.prisma, {});
    expect((await send(b.tk, o.id, trx())).body.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
    expect(await t.prisma.payment.count({ where: { orderId: o.id } })).toBe(0);
  });

  it('refunds go back by hand, never through the gateway', async () => {
    const s = await waiting();
    await decide(s.paymentId, 'release').expect(200);
    const refund = (method: string) => t.http().post(api('/admin/refunds')).set(admin).set(idem()).send({ orderId: s.orderId, amount: 1000, reason: 'asked', method, ...(method === 'MANUAL' && { externalReference: 'BK-REF-1' }) });
    expect((await refund('GATEWAY')).body.details.fields).toEqual({ method: 'INVALID' });
    expect((await refund('MANUAL')).body).toMatchObject({ status: 'COMPLETED', orderStatus: 'REFUNDED' });
  });

  it('admins need the payment permission to decide, and only those who can get the email', async () => {
    const viewer = await createUser(t.prisma, 'PLATFORM_ADMIN', { permissions: ['admin.payments.view'] });
    const s = await waiting();
    expect((await decide(s.paymentId, 'release', 'x', bearer(t.tokenFor(viewer)))).body.code).toBe('PERMISSION_DENIED');
    const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: s.paymentId, eventType: 'PAYMENT_NEEDS_REVIEW' } });
    await t.app.get(CommerceEmails).review({ outboxId: String(ev.id), aggregateId: s.paymentId, payload: ev.payload as Record<string, unknown> });
    const to = (await t.prisma.notificationLog.findMany({ where: { dedupeKey: { startsWith: `payment_review:${ev.id}:` } } })).map((m) => m.recipient);
    expect(to).toContain(p.users.PLATFORM_ADMIN.email);
    expect(to).not.toContain(viewer.email);
  });
});
