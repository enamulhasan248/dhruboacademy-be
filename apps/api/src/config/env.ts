import { z } from 'zod';

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

// Validated once at boot; a missing or malformed value stops the process (secrets come from SSM in prod).
export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().startsWith('mysql://'),
  DB_POOL: z.coerce.number().int().min(1).default(10),
  REDIS_URL: z.string().startsWith('redis://'),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().default(900),
  REFRESH_TTL_DAYS: z.coerce.number().int().default(30),
  /** Two tabs refreshing at once: a just-rotated token is accepted for this long (not treated as theft). */
  REFRESH_REUSE_GRACE_MS: z.coerce.number().int().min(0).default(10_000),
  WEB_ORIGIN: z.url(),
  API_PUBLIC_URL: z.url(),
  WEB_REVALIDATE_URL: z.url().optional(),
  WEB_REVALIDATE_SECRET: z.string().optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default('ap-south-1'),
  S3_BUCKET: z.string(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: bool.default(false),
  VIDEO_PROVIDER: z.enum(['stub']).default('stub'), // bunny | cloudflare adapters: Arch §12 Q1
  VIDEO_WEBHOOK_SECRET: z.string().min(8),
  MAIL_TRANSPORT: z.enum(['smtp']).default('smtp'), // ses | resend: Arch §12 Q2
  SMTP_URL: z.string().default('smtp://127.0.0.1:1025'),
  MAIL_FROM: z.string(),
  PAYMENT_GATEWAY: z.enum(['stub']).default('stub'), // sslcommerz adapter later (D-038)
  IP_HASH_SECRET: z.string().min(8),
  API_DOCS: bool.default(false),
  SENTRY_DSN: z.string().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** db.backup target (separate bucket, Object Lock in prod); unset = job skipped. */
  BACKUP_BUCKET: z.string().optional(),
  MYSQLDUMP_PATH: z.string().default('mysqldump'),
});

export type Env = z.infer<typeof envSchema>;
export const ENV = Symbol('ENV');

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const r = envSchema.safeParse(source);
  if (!r.success) {
    // Names only: values may be secrets.
    const bad = r.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid environment: ${bad}`);
  }
  return r.data;
}
