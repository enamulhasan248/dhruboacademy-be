import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { Prisma, withAudit } from '@shikhi/db';
import type { Job } from 'bullmq';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, randomUUID } from 'node:crypto';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { RedisService } from '../../infra/redis';
import { JobRegistry } from '../../jobs/job-registry';
import { enqueue } from '../notifications/outbox';
import type { MarketingDto } from './marketing.dto';

interface Stored {
  enabled: boolean;
  pixelId: string;
  /** AES-256-GCM: base64(iv ‖ tag ‖ ciphertext). The database, its backups and the audit log never hold the token itself. */
  token: string;
  testEventCode: string;
  domainCode: string;
  googleCode: string;
}
/** What the browser told us when the student acted; the event itself may be sent days later (bKash review). */
interface Visitor {
  fbp?: string;
  fbc?: string;
  ip?: string | null;
  userAgent?: string | null;
  eventId?: string;
}
interface MetaEvent {
  name: string;
  id: string;
  at: Date;
  path: string;
  visitor: Visitor;
  person?: { id?: string | null; email?: string | null; phone?: string | null };
  data?: Record<string, unknown>;
}

export const MARKETING_KEY = 'marketing';
const NONE: Stored = { enabled: false, pixelId: '', token: '', testEventCode: '', domainCode: '', googleCode: '' };
const GRAPH = 'https://graph.facebook.com/v27.0';
const MAX_AGE_MS = 7 * 86400_000; // Meta refuses older events
const KEEP_SECONDS = 8 * 86400;
const FB_COOKIE = /^fb\.\d\.\d{1,16}\.[\w.-]{1,400}$/;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const cookie = (v: unknown) => (typeof v === 'string' && FB_COOKIE.test(v) ? v : undefined);

/** Meta Pixel and Conversions API, and Google's site verification (D-060): one platform_settings row, edited by the Super Admin only. */
@Injectable()
export class MarketingService implements OnModuleInit {
  private readonly log = new Logger(MarketingService.name);
  /** shortcut: derived from JWT_ACCESS_SECRET, so no new server setting; if that secret changes, the token must be entered again. */
  private readonly key: Buffer;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly registry: JobRegistry,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.key = Buffer.from(hkdfSync('sha256', env.JWT_ACCESS_SECRET, '', 'marketing-token', 32));
  }

  onModuleInit() {
    const on = (name: string, fn: (id: string) => Promise<unknown>) => this.registry.handle('meta', name, (j: Job<{ aggregateId: string }>) => fn(j.data.aggregateId));
    on('ORDER_PAID', (id) => this.orderPaid(id));
    on('USER_REGISTERED', (id) => this.registered(id));
    on('CONTACT_RECEIVED', (id) => this.contacted(id));
  }

  // ---------------------------------------------------------------- settings
  private async stored(): Promise<Stored> {
    const row = await this.prisma.db.platformSetting.findUnique({ where: { key: MARKETING_KEY }, select: { value: true } });
    return { ...NONE, ...(row?.value as Partial<Stored> | undefined) };
  }

  private encrypt(token: string) {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    const body = Buffer.concat([c.update(token, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  }

  /** Empty when none is saved, or when the server secret changed since: both mean "enter it again". */
  private decrypt(stored: string) {
    try {
      const b = Buffer.from(stored, 'base64');
      const d = createDecipheriv('aes-256-gcm', this.key, b.subarray(0, 12), { authTagLength: 16 }).setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    } catch {
      return '';
    }
  }

  async forWeb() {
    const s = await this.stored();
    return { origin: this.env.WEB_ORIGIN, pixelId: s.enabled ? s.pixelId : null, domainCode: s.domainCode, googleCode: s.googleCode };
  }

  async forAdmin() {
    const { token, ...s } = await this.stored();
    return { ...s, hasToken: !!this.decrypt(token) };
  }

  async save(ctx: RequestCtx, { accessToken, ...d }: MarketingDto) {
    const token = accessToken ? this.encrypt(accessToken) : (await this.stored()).token;
    const fields = { ...(!d.pixelId && { pixelId: 'REQUIRED' }), ...(!this.decrypt(token) && { accessToken: 'REQUIRED' }) };
    if (d.enabled && Object.keys(fields).length) throw new AppError('VALIDATION_FAILED', { fields });
    const value = { ...d, token } as unknown as Prisma.InputJsonValue;
    await withAudit(
      this.prisma.db,
      ctx,
      async (tx) => {
        await tx.platformSetting.upsert({
          where: { key: MARKETING_KEY },
          create: { key: MARKETING_KEY, value, description: 'Meta and Google codes (Meta & Google page)', updatedById: ctx.userId },
          update: { value, updatedById: ctx.userId },
        });
        // The web drops its cached copy (tag site:marketing), as for a published site page.
        await enqueue(tx, { eventType: 'SITE_PAGE_PUBLISHED', aggregateType: 'platform_setting', aggregateId: MARKETING_KEY });
      },
      { action: 'MARKETING_SAVED' },
    );
    return this.forAdmin();
  }

  async test(ctx: RequestCtx) {
    const s = await this.stored();
    const fields = { ...(!s.pixelId && { pixelId: 'REQUIRED' }), ...(!this.decrypt(s.token) && { accessToken: 'REQUIRED' }), ...(!s.testEventCode && { testEventCode: 'REQUIRED' }) };
    if (Object.keys(fields).length) throw new AppError('VALIDATION_FAILED', { fields });
    try {
      await this.send(s, { name: 'PageView', id: `test-${randomUUID()}`, at: new Date(), path: '', visitor: { ip: ctx.ip, userAgent: ctx.userAgent } });
      return { sent: true, error: null };
    } catch (e) {
      return { sent: false, error: (e as Error).message.replace(/^Meta \d+: /, '') };
    }
  }

  // ---------------------------------------------------------------- events
  /** Call inside the write's transaction, so it is there before the worker sees the event. Never fails the caller. */
  async remember(ctx: RequestCtx, id: string, eventId?: string) {
    try {
      if (!(await this.stored()).enabled) return;
      const v: Visitor = { fbp: cookie(ctx.cookies?._fbp), fbc: cookie(ctx.cookies?._fbc), ip: ctx.ip, userAgent: ctx.userAgent, eventId };
      await this.redis.client.set(`meta:${id}`, JSON.stringify(v), 'EX', KEEP_SECONDS);
    } catch (e) {
      this.log.warn(`visitor not remembered: ${(e as Error).message}`);
    }
  }

  private async visitor(id: string, userId?: string | null): Promise<Visitor> {
    const v = JSON.parse((await this.redis.client.get(`meta:${id}`)) ?? '{}') as Visitor;
    if (v.fbc || !userId) return v;
    // Pixel blocked: rebuild its click cookie from the ad link we recorded ourselves. A cut-off id (column limit) is useless.
    const t = await this.prisma.db.attributionTouch.findFirst({ where: { userId, fbclid: { not: null } }, orderBy: { id: 'desc' }, select: { fbclid: true, occurredAt: true } });
    return t?.fbclid && t.fbclid.length < 255 ? { ...v, fbc: `fb.1.${t.occurredAt.getTime()}.${t.fbclid}` } : v;
  }

  /** Money confirmed → Purchase; a course that cost nothing → Lead. */
  async orderPaid(id: string) {
    const o = await this.prisma.db.order.findUnique({ where: { id }, include: { user: true, course: { select: { slug: true } } } });
    if (!o?.paidAt) return 'skipped';
    const value = o.totalAmount.toNumber();
    return this.report({
      name: value ? 'Purchase' : 'Lead',
      id: `${value ? 'purchase' : 'lead'}-${o.id}`,
      at: o.paidAt,
      path: `/checkout/${o.course.slug}`,
      visitor: await this.visitor(o.id, o.userId),
      person: o.user,
      data: { value, currency: o.currency, content_ids: [o.courseId], content_name: o.courseTitle, content_type: 'product' },
    });
  }

  async registered(id: string) {
    const u = await this.prisma.db.user.findUnique({ where: { id } });
    if (!u) return 'skipped';
    return this.report({ name: 'CompleteRegistration', id: `reg-${u.id}`, at: u.createdAt, path: '/register', visitor: await this.visitor(u.id, u.id), person: u });
  }

  async contacted(id: string) {
    const m = await this.prisma.db.contactMessage.findUnique({ where: { id } });
    if (!m) return 'skipped';
    const visitor = await this.visitor(m.id, m.userId);
    return this.report({ name: 'Lead', id: visitor.eventId ?? `lead-${m.id}`, at: m.createdAt, path: '/contact', visitor, person: { id: m.userId, email: m.email, phone: m.phone } });
  }

  private async report(e: MetaEvent) {
    const s = await this.stored();
    if (!s.enabled) return 'off';
    if (Date.now() - e.at.getTime() > MAX_AGE_MS) return 'too-old';
    await this.send(s, e);
    return 'sent';
  }

  private async send(s: Stored, { visitor: v, person: p, ...e }: MetaEvent) {
    const token = this.decrypt(s.token);
    if (!token) throw new Error('Meta access token missing: enter it again on the Meta & Google page');
    const hashed = (x?: string | null) => (x ? [sha256(x)] : undefined);
    const res = await fetch(`${GRAPH}/${s.pixelId}/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // undefined fields are left out by JSON.stringify
      body: JSON.stringify({
        access_token: token, // in the body, so it never shows in a URL or a log
        test_event_code: s.testEventCode || undefined,
        data: [
          {
            event_name: e.name,
            event_id: e.id,
            event_time: Math.floor(e.at.getTime() / 1000),
            action_source: 'website',
            event_source_url: `${this.env.WEB_ORIGIN}/en${e.path}`,
            user_data: {
              em: hashed(p?.email?.trim().toLowerCase()),
              ph: hashed(p?.phone?.replace(/\D/g, '')),
              external_id: hashed(p?.id),
              fbp: v.fbp,
              fbc: v.fbc,
              client_ip_address: v.ip ?? undefined,
              client_user_agent: v.userAgent ?? undefined,
            },
            custom_data: e.data,
          },
        ],
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) return;
    const err = ((await res.json().catch(() => null)) as { error?: { message?: string; error_user_msg?: string } } | null)?.error;
    throw new Error(`Meta ${res.status}: ${(err?.error_user_msg || err?.message || 'no details').replaceAll(token, '***')}`);
  }
}
