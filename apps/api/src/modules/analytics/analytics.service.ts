import { Inject, Injectable } from '@nestjs/common';
import { withAudit, type Prisma } from '@shikhi/db';
import { createHmac } from 'node:crypto';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { TIME_ZONE } from '../../jobs/queues';
import { channelOf } from './channel';

export interface TouchInput {
  anonId: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  fbclid?: string;
  gclid?: string;
  ttclid?: string;
  referrer?: string;
  landingPath: string;
}

export interface EventInput {
  eventUid: string;
  name: string;
  anonId: string;
  occurredAt?: string;
  sessionId?: string;
  pagePath?: string;
  courseId?: string;
  nodeId?: string;
  engagedMs?: number;
  properties?: Record<string, unknown>;
}
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|facebookexternalhit|curl|wget|python-requests/i;
const MAX_ENGAGED_MS = 30 * 60_000;

const dhakaDay = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });

/** X-06 / metric #1: attribution touches. Events, rollups and dashboards arrive in BE-5.4. */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** IPs are stored only as an HMAC with a daily salt (Arch §6 Personal data). */
  hashIp(ip: string | null | undefined, day = dhakaDay()) {
    return ip ? createHmac('sha256', this.env.IP_HASH_SECRET).update(`${day}|${ip}`).digest('hex') : null;
  }

  async recordTouch(ctx: RequestCtx, t: TouchInput) {
    const ownHost = new URL(this.env.WEB_ORIGIN).hostname;
    await withAudit(this.prisma.db, ctx, (tx) =>
      tx.attributionTouch.create({
        data: {
          anonymousId: t.anonId,
          userId: ctx.userId,
          channel: channelOf(t, ownHost),
          utmSource: t.utmSource, utmMedium: t.utmMedium, utmCampaign: t.utmCampaign, utmContent: t.utmContent, utmTerm: t.utmTerm,
          fbclid: t.fbclid, gclid: t.gclid, ttclid: t.ttclid,
          referrer: t.referrer,
          landingPath: t.landingPath,
          ipHash: this.hashIp(ctx.ip),
          userAgent: ctx.userAgent?.slice(0, 500),
        },
      }),
    );
  }

  /** At signup: claim the visitor's anonymous touches; first and last (signup) touch for users (X-06). */
  async linkTouches(tx: Prisma.TransactionClient, anonId: string, userId: string) {
    const touches = await tx.attributionTouch.findMany({ where: { anonymousId: anonId, userId: null }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }], select: { id: true } });
    if (!touches.length) return { first: null, last: null };
    await tx.attributionTouch.updateMany({ where: { id: { in: touches.map((t) => t.id) } }, data: { userId } });
    return { first: touches[0].id, last: touches[touches.length - 1].id };
  }

  /**
   * POST /analytics/events (#2, #3): server time is the truth. Bots are dropped, client time is clamped to the last
   * 24 h, engaged time to 30 min, and `event_uid` makes a re-sent batch a no-op.
   */
  async ingest(ctx: RequestCtx, events: EventInput[]) {
    if (BOT.test(ctx.userAgent ?? '') || !ctx.userAgent) return { accepted: 0 };
    const now = Date.now();
    const anonIds = [...new Set(events.map((e) => e.anonId))];
    const touches = await this.prisma.db.attributionTouch.findMany({ where: { anonymousId: { in: anonIds } }, orderBy: { id: 'desc' }, select: { id: true, anonymousId: true } });
    const touchOf = new Map<string, bigint>();
    for (const t of touches) if (!touchOf.has(t.anonymousId)) touchOf.set(t.anonymousId, t.id);
    const device = /tablet|ipad/i.test(ctx.userAgent) ? 'tablet' : /mobi|android|iphone/i.test(ctx.userAgent) ? 'mobile' : 'desktop';
    const rows = events.map((e) => {
      const t = e.occurredAt ? new Date(e.occurredAt).getTime() : NaN;
      const occurredAt = new Date(Number.isFinite(t) && t <= now && t >= now - 86400_000 ? t : now);
      return {
        eventUid: e.eventUid, eventName: e.name, anonymousId: e.anonId, userId: ctx.userId, sessionId: e.sessionId, touchId: touchOf.get(e.anonId) ?? null,
        courseId: e.courseId, nodeId: e.nodeId, pagePath: e.pagePath?.slice(0, 1000), engagedMs: e.engagedMs == null ? null : Math.min(Math.max(0, Math.round(e.engagedMs)), MAX_ENGAGED_MS),
        locale: ctx.locale, deviceType: device, properties: (e.properties ?? undefined) as Prisma.InputJsonValue | undefined, occurredAt,
      };
    });
    const r = await withAudit(this.prisma.db, ctx, (tx) => tx.analyticsEvent.createMany({ data: rows, skipDuplicates: true }));
    return { accepted: r.count };
  }

  /** Latest touch of a user, for orders.attribution_touch_id (metric #4). */
  async lastTouchOf(userId: string) {
    return (await this.prisma.db.attributionTouch.findFirst({ where: { userId }, orderBy: { id: 'desc' }, select: { id: true } }))?.id ?? null;
  }
}
