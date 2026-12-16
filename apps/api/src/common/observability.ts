import * as Sentry from '@sentry/node';
import type { Params } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';
import type { Env } from '../config/env';

let sentryOn = false;

/** Sentry for api + worker when SENTRY_DSN is set (Arch §11); a no-op otherwise. */
export function initSentry(env: Env, process: 'api' | 'worker') {
  if (!env.SENTRY_DSN || sentryOn) return;
  Sentry.init({ dsn: env.SENTRY_DSN, environment: env.NODE_ENV, serverName: process, sendDefaultPii: false, tracesSampleRate: 0 });
  sentryOn = true;
}

/** Unexpected errors and dead-lettered jobs. Never pass request bodies (they may hold passwords or tokens). */
export function reportError(e: unknown, context: Record<string, string | number | null | undefined>) {
  if (sentryOn) Sentry.captureException(e, { tags: Object.fromEntries(Object.entries(context).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])) });
}

/** Keys whose values never reach a log line (Arch §6 Personal data). */
export const REDACT = [
  'req.headers.authorization', 'req.headers.cookie', 'req.headers["idempotency-key"]', 'res.headers["set-cookie"]',
  '*.password', '*.newPassword', '*.currentPassword', '*.token', '*.accessToken', '*.refreshToken', '*.tempPassword', '*.store_passwd',
];

/** pino JSON logs: one line per request with requestId and userId; quiet in tests. */
export function loggerParams(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      redact: { paths: REDACT, censor: '[REDACTED]' },
      customProps: (req: IncomingMessage) => {
        const r = req as IncomingMessage & { requestId?: string; user?: { id: string } };
        return { requestId: r.requestId, userId: r.user?.id };
      },
      // Query strings can carry ids, never secrets (tokens travel in bodies / headers); drop them anyway.
      serializers: { req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url?.split('?')[0] }) },
      autoLogging: { ignore: (req: IncomingMessage) => req.url === '/healthz' || req.url === '/readyz' },
    },
  };
}
