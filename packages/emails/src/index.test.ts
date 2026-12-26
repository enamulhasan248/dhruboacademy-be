import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderEmail } from './index';

test('every template renders in en and bn with the link in text and html', () => {
  const cases = [
    ['verify_email', { name: 'Ayesha', url: 'https://x.bd/en/verify?token=abc' }],
    ['password_reset', { name: 'Ayesha', url: 'https://x.bd/en/reset?token=abc' }],
    ['teacher_welcome', { name: 'Tanvir', loginUrl: 'https://x.bd/en/login', expiresInHours: 72 }],
    ['admin_welcome', { name: 'Sabina', loginUrl: 'https://x.bd/en/login', expiresInHours: 72 }],
    ['receipt', { name: 'A', orderNo: 'ORD-2026-000001', courseTitle: 'C', amount: '1,000.00', paidAt: '2 Dec 2026', url: 'https://x.bd/en/learn/c' }],
    ['refund_notice', { name: 'A', orderNo: 'ORD-2026-000001', courseTitle: 'C', amount: '500.00', accessEnded: true, url: 'https://x.bd/en/account/orders/1' }],
    ['payment_rejected', { name: 'Ayesha', orderNo: 'ORD-2026-000001', courseTitle: 'English 101', amount: '1000.00', transactionId: 'BKA1B2C3D4', reason: 'The amount was 500 BDT', url: 'https://x.bd/en/checkout/english-101' }],
    ['payment_review', { name: 'Admin', orderNo: 'ORD-2026-000001', status: 'ON_HOLD', amount: '1000.00', url: 'https://x.bd/en/admin/payments' }],
  ] as const;
  for (const [t, d] of cases)
    for (const l of ['en', 'bn'] as const) {
      const r = renderEmail(t, l, d as never);
      const url = 'url' in d ? d.url : (d as { loginUrl: string }).loginUrl;
      assert.ok(r.subject.length > 5);
      assert.ok(r.text.includes(url) && r.html.includes(url));
      assert.ok(r.html.includes(`lang="${l}"`));
    }
});

test('escapes user text in html', () => {
  const r = renderEmail('verify_email', 'en', { name: '<script>x</script>', url: 'https://x.bd/?a=1&b=2' });
  assert.ok(!r.html.includes('<script>'));
  assert.ok(r.html.includes('a=1&amp;b=2'));
});

test('receipt lists every detail in text and html, escaped, under the logo', () => {
  const d = { name: 'A', orderNo: 'ORD-2026-000001', courseTitle: 'Maths <b>& more', amount: '1,000.00', paidAt: '2 Dec 2026', url: 'https://x.bd/en/learn/c' };
  const r = renderEmail('receipt', 'en', d);
  assert.ok(r.text.includes('Order: ORD-2026-000001\nCourse: Maths <b>& more\nPaid: 2 Dec 2026\nAmount: BDT 1,000.00'));
  for (const v of [d.orderNo, 'Maths &lt;b&gt;&amp; more', d.paidAt, `BDT ${d.amount}`, 'src="https://x.bd/brand/logo-mark.png"']) assert.ok(r.html.includes(v), v);
});
