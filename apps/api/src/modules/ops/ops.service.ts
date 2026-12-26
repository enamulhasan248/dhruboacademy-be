import { S3Client } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { withAudit, withSystem } from '@shikhi/db';
import { spawn } from 'node:child_process';
import { createGzip } from 'node:zlib';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis';
import { JobRegistry } from '../../jobs/job-registry';
import { QUEUES, type QueueName } from '../../jobs/queues';
import { QueuesService } from '../../jobs/queues.service';
import { MARKETING_KEY } from '../marketing/marketing.service';
import { PAYMENT_METHODS_KEY } from '../payments/payment-methods.service';
import { PayoutsService } from '../payouts/payouts.service';

/** Policy values an admin may change (W3-22), with sane bounds. The DB triggers read the same rows. */
export const SETTINGS: Record<string, { min: number; max: number }> = {
  order_ttl_minutes: { min: 5, max: 1440 },
  refund_window_days: { min: 0, max: 60 },
  gateway_min_amount: { min: 1, max: 1000 },
  gateway_max_amount: { min: 1000, max: 5_000_000 },
  max_payment_attempts: { min: 1, max: 50 },
  max_login_failures: { min: 3, max: 20 },
  lockout_minutes: { min: 1, max: 1440 },
};

const PURGE: { table: 'auth_events' | 'media_access_logs' | 'analytics_events'; column: string; months: number }[] = [
  { table: 'auth_events', column: 'created_at', months: 12 },
  { table: 'media_access_logs', column: 'created_at', months: 12 },
  { table: 'analytics_events', column: 'received_at', months: 13 },
];

/** mysqldump arguments for a consistent, non-locking logical dump (X-09). Password goes via MYSQL_PWD, never argv. */
export function dumpArgs(databaseUrl: string) {
  const u = new URL(databaseUrl);
  return {
    args: ['--single-transaction', '--quick', '--routines', '--triggers', '--events', '--set-gtid-purged=OFF', '--no-tablespaces', '-h', u.hostname, '-P', u.port || '3306', '-u', decodeURIComponent(u.username), u.pathname.slice(1)],
    password: decodeURIComponent(u.password),
  };
}

/** Admin operations (W3-22, W3-24, W3-25) and the night jobs: ledger check, log purge, DB backup. */
@Injectable()
export class OpsService implements OnModuleInit {
  private readonly log = new Logger(OpsService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly registry: JobRegistry,
    private readonly queues: QueuesService,
    private readonly payouts: PayoutsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    this.registry.schedule({ id: 'ledger.reconcile', queue: 'analytics', pattern: '0 1 * * *' }, () => this.ledgerCheck());
    this.registry.schedule({ id: 'db.backup', queue: 'maintenance', pattern: '0 2 * * *' }, () => this.backup());
    this.registry.schedule({ id: 'logs.purge', queue: 'maintenance', pattern: '0 3 * * 0' }, () => this.purgeLogs());
  }

  // ---- night jobs ----
  /** 01:00: the ledger must agree with payments, refunds and balances; coupon counters with redemptions. */
  async ledgerCheck() {
    const reconciliation = await this.payouts.reconciliation();
    const drift = await this.prisma.db.$queryRaw<{ id: string; code: string; active_redemptions: number; actual: bigint }[]>`SELECT * FROM v_coupon_counter_drift`;
    const result = { at: new Date().toISOString(), ok: reconciliation.every((r) => r.ok) && drift.length === 0, reconciliation, couponDrift: drift.map((d) => ({ couponId: d.id, code: d.code, counter: Number(d.active_redemptions), actual: Number(d.actual) })) };
    await this.redis.client.set('ops:ledger-check', JSON.stringify(result)).catch(() => undefined);
    if (!result.ok) this.log.error(`ledger reconciliation mismatch: ${JSON.stringify(result)}`); // alert (Sentry: BE-6.1)
    return result;
  }

  /** 03:00 Sunday: only the purgeable logs, and only with @app_allow_log_purge (money and audit logs never). */
  async purgeLogs() {
    const deleted: Record<string, number> = {};
    for (const p of PURGE) {
      let total = 0;
      for (;;) {
        const n = await withSystem(this.prisma.db, 'logs.purge', async (tx) => {
          await tx.$executeRaw`SET @app_allow_log_purge = 1`;
          try {
            return await tx.$executeRawUnsafe(`DELETE FROM ${p.table} WHERE ${p.column} < UTC_TIMESTAMP(3) - INTERVAL ${p.months} MONTH LIMIT 5000`);
          } finally {
            await tx.$executeRaw`SET @app_allow_log_purge = NULL`;
          }
        });
        total += n;
        if (n < 5000) break;
      }
      deleted[p.table] = total;
    }
    return deleted;
  }

  /** 02:00: mysqldump → gzip → S3 backups bucket (on top of RDS snapshots). Skipped when not configured (local). */
  async backup() {
    if (!this.env.BACKUP_BUCKET) return { skipped: 'BACKUP_BUCKET not set' };
    const { args, password } = dumpArgs(this.env.DATABASE_URL);
    const key = `db/${new Date().toISOString().slice(0, 10).replace(/-/g, '/')}/edtech-${Date.now()}.sql.gz`;
    const dump = spawn(this.env.MYSQLDUMP_PATH, args, { env: { ...process.env, MYSQL_PWD: password }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    dump.stderr.on('data', (c) => (stderr = (stderr + c).slice(-2000)));
    const exited = new Promise<number>((resolve, reject) => dump.on('error', reject).on('close', resolve));
    const s3 = new S3Client({ region: this.env.S3_REGION, endpoint: this.env.S3_ENDPOINT, forcePathStyle: this.env.S3_FORCE_PATH_STYLE });
    await new Upload({ client: s3, params: { Bucket: this.env.BACKUP_BUCKET, Key: key, Body: dump.stdout.pipe(createGzip()), ContentType: 'application/gzip' } }).done();
    const code = await exited;
    if (code !== 0) throw new Error(`mysqldump exited ${code}: ${stderr.replace(password, '***')}`);
    const info = { at: new Date().toISOString(), bucket: this.env.BACKUP_BUCKET, key };
    await this.redis.client.set('ops:last-backup', JSON.stringify(info)).catch(() => undefined);
    return info;
  }

  // ---- W3-24 jobs ----
  async jobs() {
    const queues = [];
    const failed = [];
    for (const name of QUEUES) {
      const q = this.queues.get(name);
      queues.push({ name, counts: await q.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed', 'paused') });
      for (const j of await q.getFailed(0, 19)) failed.push({ queue: name, id: j.id, name: j.name, failedReason: j.failedReason, attemptsMade: j.attemptsMade, finishedOn: j.finishedOn ? new Date(j.finishedOn) : null });
    }
    const [pending, oldest, failedOutbox, lastBackup, ledger] = await Promise.all([
      this.prisma.db.outboxEvent.count({ where: { status: 'PENDING' } }),
      this.prisma.db.outboxEvent.findFirst({ where: { status: 'PENDING' }, orderBy: { id: 'asc' }, select: { createdAt: true } }),
      this.prisma.db.outboxEvent.count({ where: { status: 'FAILED' } }),
      this.redis.client.get('ops:last-backup').catch(() => null),
      this.redis.client.get('ops:ledger-check').catch(() => null),
    ]);
    return {
      queues, deadLetter: failed,
      outbox: { pending, oldestPendingAt: oldest?.createdAt ?? null, backlogSeconds: oldest ? Math.round((Date.now() - oldest.createdAt.getTime()) / 1000) : 0, failed: failedOutbox },
      lastBackup: lastBackup ? JSON.parse(lastBackup) : null, lastLedgerCheck: ledger ? JSON.parse(ledger) : null,
    };
  }

  async retry(queue: string, jobId: string) {
    if (!(QUEUES as readonly string[]).includes(queue)) throw new AppError('NOT_FOUND');
    const job = await this.queues.get(queue as QueueName).getJob(jobId);
    if (!job || !(await job.isFailed())) throw new AppError('NOT_FOUND');
    await job.retry();
    return { queue, id: job.id, state: await job.getState() };
  }

  // ---- W3-22 settings ----
  async settings() {
    const rows = await this.prisma.db.platformSetting.findMany({ where: { key: { notIn: [PAYMENT_METHODS_KEY, MARKETING_KEY] } }, orderBy: { key: 'asc' } }); // these have their own pages
    return rows.map((r) => ({ key: r.key, value: r.value, description: r.description, editable: !!SETTINGS[r.key], bounds: SETTINGS[r.key] ?? null, updatedAt: r.updatedAt }));
  }

  async setSetting(ctx: RequestCtx, key: string, value: number, reason: string) {
    const b = SETTINGS[key];
    if (!b) throw new AppError('NOT_FOUND');
    if (!(value >= b.min && value <= b.max)) throw new AppError('VALIDATION_FAILED', { fields: { value: 'INVALID' }, bounds: b });
    await withAudit(this.prisma.db, ctx, (tx) => tx.platformSetting.update({ where: { key }, data: { value, updatedById: ctx.userId } }), { action: 'SETTING_CHANGED', reason });
    return (await this.settings()).find((s) => s.key === key);
  }

  // ---- W3-25 monitoring ----
  async sharing() {
    const rows = await this.prisma.db.$queryRaw<{ user_id: string; distinct_ips: bigint; url_requests: bigint; last_seen: Date }[]>`SELECT * FROM v_possible_account_sharing ORDER BY distinct_ips DESC`;
    const users = new Map((await this.prisma.db.user.findMany({ where: { id: { in: rows.map((r) => r.user_id) } }, select: { id: true, fullName: true, email: true } })).map((u) => [u.id, u]));
    return rows.map((r) => ({ user: users.get(r.user_id) ?? { id: r.user_id }, distinctIps: Number(r.distinct_ips), urlRequests: Number(r.url_requests), lastSeen: r.last_seen }));
  }

  async signIns(days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    const rows = await this.prisma.db.authEvent.groupBy({ by: ['eventType', 'emailAttempted'], where: { createdAt: { gte: since }, eventType: { in: ['LOGIN_FAILED', 'LOCKED_OUT', 'TOKEN_REUSE_DETECTED'] } }, _count: true, _max: { createdAt: true } });
    return rows.map((r) => ({ eventType: r.eventType, email: r.emailAttempted, count: r._count, lastAt: r._max.createdAt })).sort((a, b) => b.count - a.count);
  }

  async emails(days = 7) {
    const since = new Date(Date.now() - days * 86400_000);
    const [byStatus, problems] = await Promise.all([
      this.prisma.db.notificationLog.groupBy({ by: ['status'], where: { queuedAt: { gte: since } }, _count: true }),
      this.prisma.db.notificationLog.findMany({ where: { queuedAt: { gte: since }, status: { in: ['FAILED', 'BOUNCED', 'COMPLAINED', 'SUPPRESSED'] } }, orderBy: { id: 'desc' }, take: 100, select: { id: true, template: true, recipient: true, status: true, attempts: true, lastError: true, queuedAt: true } }),
    ]);
    return { byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count])), problems: problems.map((p) => ({ ...p, id: String(p.id) })) };
  }
}
