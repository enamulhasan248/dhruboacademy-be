import { withSystem } from '@shikhi/db';
import { randomUUID } from 'node:crypto';
import { AuthEmails } from '../src/modules/auth/auth-emails';
import { createTestApp, resetRateLimits, type TestApp } from './helpers';

// End to end through the SMTP adapter into Mailpit (compose), then the link from the email is used.
const MAILPIT = process.env.MAILPIT_URL ?? 'http://127.0.0.1:8025';

let t: TestApp;
beforeAll(async () => (t = await createTestApp()));
afterAll(() => t.close());
beforeEach(() => resetRateLimits(t));

async function lastMailTo(to: string) {
  for (let i = 0; i < 20; i++) {
    const list = (await (await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json()) as { messages: { ID: string }[] };
    if (list.messages.length) return (await (await fetch(`${MAILPIT}/api/v1/message/${list.messages[0].ID}`)).json()) as { Subject: string; Text: string; HTML: string };
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no mail to ${to}`);
}

it('verification email (bn) carries a working single-use link; a repeat job sends nothing (X-07)', async () => {
  const e = `mail-${randomUUID().slice(0, 8)}@test.bd`;
  const reg = await t.http().post('/api/v1/auth/register').send({ email: e, password: 'correct horse battery', fullName: 'আয়েশা', preferredLocale: 'bn' });
  const outbox = await t.prisma.outboxEvent.findFirstOrThrow({ where: { aggregateId: reg.body.user.id, eventType: 'USER_REGISTERED' } });
  const job = { outboxId: String(outbox.id), aggregateId: reg.body.user.id, payload: {} };
  const emails = t.app.get(AuthEmails);
  expect(await emails.verifyEmail(job)).toBe('sent');
  expect(await emails.verifyEmail(job)).toBe('skipped');

  const mail = await lastMailTo(e);
  expect(mail.Subject).toContain('যাচাই');
  const token = /verify\?token=([A-Za-z0-9_-]+)/.exec(mail.Text)![1];
  expect(mail.Text).toContain('/bn/verify?token=');
  await t.http().post('/api/v1/auth/verify-email').send({ token }).expect(200);

  const log = await t.prisma.notificationLog.findUniqueOrThrow({ where: { dedupeKey: `verify_email:${outbox.id}` } });
  expect(log).toMatchObject({ status: 'SENT', template: 'verify_email', locale: 'bn', recipient: e });
  expect(JSON.stringify(log.payload)).not.toContain(token); // no secrets in the delivery log
});

it('suppressed addresses are skipped', async () => {
  const e = `bounced-${randomUUID().slice(0, 8)}@test.bd`;
  const reg = await t.http().post('/api/v1/auth/register').send({ email: e, password: 'correct horse battery', fullName: 'B', preferredLocale: 'en' });
  await withSystem(t.prisma, 'test', (tx) => tx.notificationSuppression.create({ data: { channel: 'EMAIL', addressNormalized: e, reason: 'BOUNCE' } }));
  expect(await t.app.get(AuthEmails).verifyEmail({ outboxId: `sup-${randomUUID()}`, aggregateId: reg.body.user.id, payload: {} })).toBe('suppressed');
});
