import { OUTBOX_ROUTES } from './queues';

// Every event the API or the DB writes to outbox_events needs a queue, or the relay marks it FAILED.
const WRITTEN = [
  'USER_REGISTERED', 'EMAIL_VERIFICATION_REQUESTED', 'PASSWORD_RESET_REQUESTED', 'TEACHER_CREATED', // auth / users
  'COURSE_CHANGED', 'COURSE_PUBLISHED', 'MEDIA_WEBHOOK', 'REFUND_REQUESTED', 'SITE_PAGE_PUBLISHED', // courses, media, payments, site pages
  'PAYMENT_REJECTED', // payment review
  'CONTACT_RECEIVED', // contact form
  'ORDER_PAID', 'REFUND_COMPLETED', 'PAYMENT_NEEDS_REVIEW', // DB triggers (001_rules.sql)
];
it('routes every outbox event type', () => {
  expect(WRITTEN.filter((e) => !OUTBOX_ROUTES[e]?.length)).toEqual([]);
});
