import { withSystem } from '@shikhi/db';
import { randomUUID } from 'node:crypto';
import { CommerceEmails } from '../src/modules/commerce/commerce-emails';
import { PaymentsService } from '../src/modules/payments/payments.service';
import { PAYMENT_GATEWAY, StubPaymentGateway } from '../src/ports/payment-gateway';
import { bearer, createUser, createTestApp, personas, publishedCourse, resetRateLimits, type TestApp } from './helpers';

// Payment scenarios (Plan §7, X-01, X-02, A-06) against the stub gateway (D-038): each checks order, payment,
// enrollment and ledger state. The real SSLCommerz sandbox replaces only the adapter.
let t: TestApp;
let p: Awaited<ReturnType<typeof personas>>;
let c: Awaited<ReturnType<typeof publishedCourse>>;
let admin: Record<string, string>;
beforeAll(async () => {
  t = await createTestApp();
  p = await personas(t);
  c = await publishedCourse(t, p.users.COURSE_ADMIN, { price: 1000 });
  admin = bearer(p.token('PLATFORM_ADMIN')!);
  for (const [code, discountType, discountValue] of [[`FREE${tag}`, 'PERCENT', 100], [`TEN${tag}`, 'PERCENT', 10]] as const)
    await t.http().post(api(`/courses/${c.course.id}/coupons`)).set(c.tk).send({ code, discountType, discountValue }).expect(201);
});
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

const tag = randomUUID().slice(0, 6).toUpperCase();
const api = (path: string) => `/api/v1${path}`;
const idem = () => ({ 'idempotency-key': randomUUID() });
const buyer = async () => {
  const u = await createUser(t.prisma, 'STUDENT');
  return { u, tk: bearer(t.tokenFor(u)) };
};
const order = (tk: Record<string, string>, body: object = {}, key = idem()) => t.http().post(api('/orders')).set(tk).set(key).send({ courseId: c.course.id, expectedPrice: 1000, ...body });
const pay = async (tk: Record<string, string>, orderId: string) => (await t.http().post(api(`/orders/${orderId}/pay`)).set(tk).set(idem()).expect(200)).body as { tranId: string; paymentId: string; gatewayUrl: string };
const form = (path: string, fields: Record<string, string>) => t.http().post(api(`/payments/sslcommerz/${path}`)).type('form').send(fields);
const paid = (tranId: string, amount = '1000.00', extra: Partial<{ riskLevel: number }> = {}) => ({ tran_id: tranId, val_id: StubPaymentGateway.valId({ tranId, amount, ...extra }), amount, currency: 'BDT', status: 'VALID' });
const state = async (orderId: string) => {
  const o = await t.prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { payments: { orderBy: { initiatedAt: 'asc' } } } });
  const e = await t.prisma.enrollment.findUnique({ where: { userId_courseId: { userId: o.userId, courseId: o.courseId } } });
  const ledger = await t.prisma.transactionLog.findMany({ where: { orderId }, select: { txnType: true } });
  return { order: o.status, payments: o.payments.map((x) => x.status), enrollment: e?.status ?? null, ledger: ledger.map((l) => l.txnType).sort() };
};

describe('checkout checks (S-02)', () => {
  it('coupon check mirrors the DB; refusals use the DB codes', async () => {
    const { tk } = await buyer();
    expect((await t.http().post(api('/coupons/check')).set(tk).send({ courseId: c.course.id, code: `ten${tag}` })).body).toEqual({ courseId: c.course.id, listPrice: '1000.00', discountAmount: '100.00', totalAmount: '900.00', couponCode: `TEN${tag}` });
    expect((await t.http().post(api('/coupons/check')).set(tk).send({ courseId: c.course.id, code: 'NOPE-X' })).body.code).toBe('COUPON_NOT_FOUND');
    expect((await order(tk, { expectedPrice: 900 })).body.code).toBe('PRICE_MISMATCH');
    const unverified = await createUser(t.prisma, 'STUDENT', { emailVerifiedAt: null });
    expect((await order(bearer(t.tokenFor(unverified)))).body.code).toBe('EMAIL_NOT_VERIFIED');
    expect((await order(c.tk)).body.code).toBe('OWN_COURSE');
    expect((await t.http().post(api('/orders')).set(tk).send({ courseId: c.course.id, expectedPrice: 1000 })).body.details.fields['idempotency-key']).toBe('REQUIRED');
    expect((await order(tk, { totalAmount: 1 })).body.details.fields.totalAmount).toBe('NOT_ALLOWED');
  });

  it('Idempotency-Key replays the first response; a pending order is resumed', async () => {
    const { tk } = await buyer();
    const key = idem();
    const a = await order(tk, {}, key);
    expect(a.status).toBe(201);
    expect(a.body).toMatchObject({ status: 'PENDING', orderNo: expect.stringMatching(/^ORD-\d{4}-\d{6}$/), totalAmount: '1000.00' });
    const b = await order(tk, {}, key);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect(b.body.id).toBe(a.body.id);
    expect((await order(tk)).body.id).toBe(a.body.id); // new key, same pending order
    const withCoupon = await order(tk, { couponCode: `TEN${tag}` });
    expect(withCoupon.body).toMatchObject({ totalAmount: '900.00', couponCode: `TEN${tag}` });
    expect((await t.prisma.order.findUniqueOrThrow({ where: { id: a.body.id } })).status).toBe('CANCELLED');
  });
});

describe('payment scenarios (X-01, X-02)', () => {
  it('success: redirect → validation → PAID, enrolled, ledger; the IPN after it is a no-op; duplicate IPN ignored', async () => {
    const { tk } = await buyer();
    const o = (await order(tk)).body;
    const { tranId, gatewayUrl } = await pay(tk, o.id);
    expect(gatewayUrl).toContain(`/payments/stub/checkout?tran_id=${tranId}`);
    const r = await form('success', paid(tranId));
    expect(r.status).toBe(303);
    expect(r.headers.location).toBe(`http://localhost:3000/bn/checkout/result?order=${o.id}`); // buyer's language (DB default bn)
    expect(await state(o.id)).toEqual({ order: 'PAID', payments: ['VALIDATED'], enrollment: 'ACTIVE', ledger: ['GATEWAY_FEE', 'PAYMENT_CAPTURED'] });
    await form('ipn', paid(tranId)).expect(200);
    await form('ipn', paid(tranId)).expect(200);
    const events = await t.prisma.paymentGatewayEvent.findMany({ where: { tranId, eventType: { in: ['SUCCESS_REDIRECT', 'IPN'] } }, orderBy: { id: 'asc' } });
    expect(events.map((e) => [e.eventType, e.processingOutcome])).toEqual([['SUCCESS_REDIRECT', 'PROCESSED'], ['IPN', 'IGNORED_DUPLICATE']]);
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: o.id, eventType: 'ORDER_PAID' } })).toBe(1);
    expect((await t.http().get(api(`/orders/${o.id}`)).set(tk)).body).toMatchObject({ status: 'PAID', enrolled: true, payments: [{ status: 'VALIDATED' }] });
    expect((await order(tk)).body.code).toBe('ALREADY_ENROLLED');
  });

  it('fail and cancel leave the order payable; a later success still pays', async () => {
    const { tk } = await buyer();
    const o = (await order(tk)).body;
    const a = await pay(tk, o.id);
    await form('fail', { tran_id: a.tranId, status: 'FAILED', error: 'insufficient funds' }).expect(303);
    const b = await pay(tk, o.id);
    await form('cancel', { tran_id: b.tranId, status: 'CANCELLED' }).expect(303);
    expect(await state(o.id)).toMatchObject({ order: 'PENDING', payments: ['FAILED', 'CANCELLED'], enrollment: null });
    const c3 = await pay(tk, o.id);
    await form('ipn', paid(c3.tranId)).expect(200);
    expect(await state(o.id)).toMatchObject({ order: 'PAID', payments: ['FAILED', 'CANCELLED', 'VALIDATED'], enrollment: 'ACTIVE' });
  });

  it('late / lost IPN: reconciliation asks the gateway and settles through the same handler', async () => {
    const { tk } = await buyer();
    const o = (await order(tk)).body;
    const { tranId, paymentId } = await pay(tk, o.id);
    await withSystem(t.prisma, 'test', (tx) => tx.$executeRaw`UPDATE payments SET initiated_at = UTC_TIMESTAMP(3) - INTERVAL 20 MINUTE WHERE id = ${paymentId}`);
    (t.app.get(PAYMENT_GATEWAY) as StubPaymentGateway).markPaid({ tranId, amount: '1000.00' });
    const r = await t.app.get(PaymentsService).reconcile();
    expect(r.settled).toBeGreaterThanOrEqual(1);
    expect(await state(o.id)).toMatchObject({ order: 'PAID', enrollment: 'ACTIVE' });
  });

  it('two tabs: the second capture becomes DUPLICATE, flagged for review and refundable; the order is untouched', async () => {
    const { tk } = await buyer();
    const o = (await order(tk)).body;
    const a = await pay(tk, o.id);
    const b = await pay(tk, o.id);
    await form('success', paid(a.tranId)).expect(303);
    await form('ipn', paid(b.tranId)).expect(200); // order already PAID: DB keeps the money as DUPLICATE
    expect(await state(o.id)).toMatchObject({ order: 'PAID', payments: ['VALIDATED', 'DUPLICATE'] });
    const review = await t.prisma.$queryRaw<{ id: string }[]>`SELECT id FROM v_payments_needing_review WHERE id = ${b.paymentId}`;
    expect(review).toHaveLength(1);
    const refund = await t.http().post(api('/admin/refunds')).set(admin).set(idem()).send({ orderId: o.id, paymentId: b.paymentId, amount: 1000, reason: 'paid twice', method: 'MANUAL', externalReference: 'BKASH-TRX-1' });
    expect(refund.body).toMatchObject({ status: 'COMPLETED', orderStatus: 'PAID' });
    expect(await state(o.id)).toMatchObject({ order: 'PAID', enrollment: 'ACTIVE' });
  });

  it('expired order: money arriving after expiry still pays it', async () => {
    const setTtl = (v: string) => withSystem(t.prisma, 'test', (tx) => tx.platformSetting.update({ where: { key: 'order_ttl_minutes' }, data: { value: Number(v) } }));
    const { tk } = await buyer();
    await setTtl('0.05'); // 3 s
    let o;
    try {
      o = (await order(tk)).body;
    } finally {
      await setTtl('60');
    }
    const { tranId } = await pay(tk, o.id);
    await new Promise((r) => setTimeout(r, 3500));
    expect((await t.app.get(PaymentsService).expireOrders()).expired).toBeGreaterThanOrEqual(1);
    expect((await state(o.id)).order).toBe('EXPIRED');
    expect((await t.http().post(api(`/orders/${o.id}/pay`)).set(tk).set(idem())).body.code).toBe('ORDER_NOT_PAYABLE');
    await form('ipn', paid(tranId)).expect(200);
    expect(await state(o.id)).toMatchObject({ order: 'PAID', enrollment: 'ACTIVE' });
  });

  it('100 % coupon: paid at once, no gateway', async () => {
    const { tk } = await buyer();
    const o = (await order(tk, { couponCode: `FREE${tag}` })).body;
    expect(o).toMatchObject({ status: 'PAID', totalAmount: '0.00', enrolled: true, payments: [] });
  });

  it('risky payment (risk_level 1) goes ON_HOLD: no access until an admin decides', async () => {
    const { tk } = await buyer();
    const o = (await order(tk)).body;
    const { tranId, paymentId } = await pay(tk, o.id);
    await form('ipn', paid(tranId, '1000.00', { riskLevel: 1 })).expect(200);
    expect(await state(o.id)).toMatchObject({ order: 'PENDING', payments: ['ON_HOLD'], enrollment: null });
    expect(await t.prisma.outboxEvent.count({ where: { aggregateId: paymentId, eventType: 'PAYMENT_NEEDS_REVIEW' } })).toBe(1);
  });

  it('wrong amount from the validation API and bad signatures change nothing', async () => {
    const { tk } = await buyer();
    const o = (await order(tk)).body;
    const a = await pay(tk, o.id);
    await form('ipn', { ...paid(a.tranId), verify_sign: 'bad' }).expect(200);
    expect((await state(o.id)).payments).toEqual(['PENDING']);
    await form('ipn', paid(a.tranId, '1.00')).expect(200);
    expect(await state(o.id)).toMatchObject({ order: 'PENDING', payments: ['FAILED'], enrollment: null });
    const ev = await t.prisma.paymentGatewayEvent.findMany({ where: { tranId: a.tranId, eventType: 'IPN' }, orderBy: { id: 'asc' } });
    expect(ev.map((e) => e.processingOutcome)).toEqual(['REJECTED_SIGNATURE', 'REJECTED_AMOUNT']);
  });
});

describe('emails (X-07)', () => {
  it('receipt goes out once per order from the DB-written ORDER_PAID event', async () => {
    const { u, tk } = await buyer();
    const o = (await order(tk, { couponCode: `FREE${tag}` })).body;
    const ev = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: o.id, eventType: 'ORDER_PAID' } });
    const mails = t.app.get(CommerceEmails);
    const job = { outboxId: String(ev.id), aggregateId: o.id, payload: {} };
    expect(await mails.receipt(job)).toBe('sent');
    expect(await mails.receipt(job)).toBe('skipped');
    expect(await t.prisma.notificationLog.findUniqueOrThrow({ where: { dedupeKey: `receipt:${o.id}` } })).toMatchObject({ status: 'SENT', template: 'receipt', recipient: u.email });
  });
});

describe('refunds (A-06)', () => {
  it('partial then full (manual), gateway refund through the worker; never more than paid', async () => {
    const { u, tk } = await buyer();
    const o = (await order(tk)).body;
    const { tranId } = await pay(tk, o.id);
    await form('ipn', paid(tranId)).expect(200);
    const refund = (body: object) => t.http().post(api('/admin/refunds')).set(admin).set(idem()).send({ orderId: o.id, reason: 'customer request', ...body });
    expect((await refund({ amount: 300, method: 'MANUAL', externalReference: 'BKASH-1' })).body).toMatchObject({ status: 'COMPLETED', orderStatus: 'PARTIALLY_REFUNDED', refundedTotal: '300.00', revokeAccess: false });
    expect((await state(o.id)).enrollment).toBe('ACTIVE');
    expect((await refund({ amount: 800, method: 'MANUAL' })).body.code).toBe('REFUND_EXCEEDS_PAID');
    const gw = (await refund({ amount: 700, method: 'GATEWAY' })).body;
    expect(gw).toMatchObject({ status: 'REQUESTED', revokeAccess: true });
    const payments = t.app.get(PaymentsService);
    expect(await payments.sendGatewayRefund(gw.id)).toBe('PROCESSING');
    expect(await payments.sendGatewayRefund(gw.id)).toBe('skipped'); // job retried: no second gateway call
    await payments.reconcile(); // polls PROCESSING refunds
    expect((await payments.refundView(gw.id))).toMatchObject({ status: 'COMPLETED', orderStatus: 'REFUNDED', refundedTotal: '1000.00' });
    expect(await state(o.id)).toMatchObject({ order: 'REFUNDED', enrollment: 'REVOKED' });
    expect((await state(o.id)).ledger.filter((x) => x === 'REFUND_ISSUED')).toHaveLength(2);
    expect(await t.prisma.outboxEvent.count({ where: { eventType: 'REFUND_COMPLETED', payload: { path: '$.orderId', equals: o.id } } })).toBe(2);
    expect((await t.http().get(api('/me/courses')).set(bearer(t.tokenFor(u)))).body[0].status).toBe('REVOKED');
    // A manual refund without a reference stays open until the admin records it.
    const { tk: tk2 } = await buyer();
    const o2 = (await order(tk2)).body;
    await form('ipn', paid((await pay(tk2, o2.id)).tranId)).expect(200);
    const open = (await t.http().post(api('/admin/refunds')).set(admin).set(idem()).send({ orderId: o2.id, amount: 1000, reason: 'r', method: 'MANUAL' })).body;
    expect(open.status).toBe('REQUESTED');
    expect((await t.http().post(api(`/admin/refunds/${open.id}/complete`)).set(admin).set(idem()).send({ externalReference: 'BANK-77' })).body).toMatchObject({ status: 'COMPLETED', orderStatus: 'REFUNDED' });
    expect((await t.http().post(api('/admin/refunds')).set(bearer(p.token('COURSE_ADMIN')!)).set(idem()).send({ orderId: o2.id, amount: 1, reason: 'r', method: 'MANUAL' })).status).toBe(404);
  });

  it('the ledger reconciles with payments, refunds and teacher balances', async () => {
    const rows = await t.prisma.$queryRaw<{ check_name: string; operational: string; ledger: string }[]>`SELECT * FROM v_ledger_reconciliation`;
    for (const r of rows) expect([r.check_name, Number(r.operational)]).toEqual([r.check_name, Number(r.ledger)]);
  });
});
