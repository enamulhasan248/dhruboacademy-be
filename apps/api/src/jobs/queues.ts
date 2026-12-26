import type { JobsOptions } from 'bullmq';

/** Queues and retry policy (Arch §9). */
export const QUEUES = ['email', 'payments', 'media', 'analytics', 'maintenance'] as const;
export type QueueName = (typeof QUEUES)[number];

const keep = { removeOnComplete: { age: 7 * 86400, count: 1000 }, removeOnFail: false } as const; // failed set = dead-letter list

export const QUEUE_DEFAULTS: Record<QueueName, JobsOptions> = {
  email: { attempts: 5, backoff: { type: 'exponential', delay: 30_000 }, ...keep },
  payments: { attempts: 6, backoff: { type: 'exponential', delay: 60_000 }, ...keep },
  media: { attempts: 3, backoff: { type: 'exponential', delay: 10_000 }, ...keep },
  analytics: { attempts: 3, backoff: { type: 'exponential', delay: 60_000 }, ...keep },
  maintenance: { attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, ...keep },
};

/** outbox_events.event_type → queue. Job name = event type. Unknown types are marked FAILED by the relay. */
export const OUTBOX_ROUTES: Record<string, QueueName> = {
  USER_REGISTERED: 'email',
  EMAIL_VERIFICATION_REQUESTED: 'email',
  PASSWORD_RESET_REQUESTED: 'email',
  TEACHER_CREATED: 'email',
  ADMIN_CREATED: 'email',
  ORDER_PAID: 'email',
  REFUND_COMPLETED: 'email',
  PAYMENT_NEEDS_REVIEW: 'email',
  PAYMENT_REJECTED: 'email',
  COURSE_PUBLISHED: 'maintenance',
  COURSE_CHANGED: 'maintenance',
  SITE_PAGE_PUBLISHED: 'maintenance',
  MEDIA_WEBHOOK: 'media',
  REFUND_REQUESTED: 'payments',
};

export const TIME_ZONE = 'Asia/Dhaka';
