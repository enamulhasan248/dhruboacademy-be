import { Injectable, type OnModuleInit } from '@nestjs/common';
import { withSystem } from '@shikhi/db';
import { PrismaService } from '../../infra/prisma.service';
import { JobRegistry } from '../../jobs/job-registry';
import { TIME_ZONE } from '../../jobs/queues';

/** Asia/Dhaka calendar day (UTC+6, no DST) → its UTC range. */
export function dhakaDayRange(day: string) {
  const start = new Date(`${day}T00:00:00+06:00`);
  return { start, end: new Date(start.getTime() + 86400_000) };
}
export const dhakaToday = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: TIME_ZONE });
export const addDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);

/**
 * Daily rollups (Arch §8 Analytics pipeline): business facts from the operational tables, behaviour from events.
 * Each day is rebuilt whole (delete + insert in one transaction), so a re-run is harmless and late payments /
 * refunds are picked up by recomputing the 2 days before. shortcut: aggregation SQL lives here, not in a repository.
 */
@Injectable()
export class RollupService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: JobRegistry,
  ) {}

  onModuleInit() {
    // 00:30 Asia/Dhaka: yesterday + the 2 days before. Hourly: today, so the dashboard is at most an hour behind.
    this.registry.schedule({ id: 'analytics.rollup', queue: 'analytics', pattern: '30 0 * * *' }, () => {
      const today = dhakaToday();
      return this.rollupDays([addDays(today, -1), addDays(today, -2), addDays(today, -3)]);
    });
    this.registry.schedule({ id: 'analytics.rollup.today', queue: 'analytics', pattern: '5 * * * *' }, () => this.rollupDays([dhakaToday()]));
  }

  async rollupDays(days: string[]) {
    for (const day of days) await this.rollupDay(day);
    return { days };
  }

  async rollupDay(day: string) {
    const { start: s, end: e } = dhakaDayRange(day);
    await withSystem(this.prisma.db, 'analytics.rollup', async (tx) => {
      await tx.$executeRaw`DELETE FROM analytics_daily_source WHERE day = ${day}`;
      await tx.$executeRaw`
        INSERT INTO analytics_daily_source (day, channel, campaign, visits, unique_visitors, signups, checkouts, paid_orders, revenue, refunds, ad_spend, computed_at)
        SELECT ${day}, channel, campaign, SUM(visits), SUM(uv), SUM(signups), SUM(checkouts), SUM(paid), SUM(revenue), SUM(refunds), SUM(spend), UTC_TIMESTAMP(3) FROM (
          SELECT channel, COALESCE(utm_campaign, '') AS campaign, COUNT(*) AS visits, COUNT(DISTINCT anonymous_id) AS uv, 0 AS signups, 0 AS checkouts, 0 AS paid, 0 AS revenue, 0 AS refunds, 0 AS spend
            FROM attribution_touches WHERE occurred_at >= ${s} AND occurred_at < ${e} GROUP BY channel, campaign
          UNION ALL
          SELECT COALESCE(t.channel, 'DIRECT'), COALESCE(t.utm_campaign, ''), 0, 0, COUNT(*), 0, 0, 0, 0, 0
            FROM users u LEFT JOIN attribution_touches t ON t.id = u.signup_touch_id
           WHERE u.role = 'STUDENT' AND u.created_at >= ${s} AND u.created_at < ${e} GROUP BY 1, 2
          UNION ALL
          SELECT COALESCE(t.channel, 'DIRECT'), COALESCE(t.utm_campaign, ''), 0, 0, 0, COUNT(*), 0, 0, 0, 0
            FROM orders o LEFT JOIN attribution_touches t ON t.id = o.attribution_touch_id
           WHERE o.created_at >= ${s} AND o.created_at < ${e} GROUP BY 1, 2
          UNION ALL
          SELECT COALESCE(t.channel, 'DIRECT'), COALESCE(t.utm_campaign, ''), 0, 0, 0, 0, COUNT(*), SUM(o.total_amount), 0, 0
            FROM orders o LEFT JOIN attribution_touches t ON t.id = o.attribution_touch_id
           WHERE o.paid_at >= ${s} AND o.paid_at < ${e} GROUP BY 1, 2
          UNION ALL
          SELECT COALESCE(t.channel, 'DIRECT'), COALESCE(t.utm_campaign, ''), 0, 0, 0, 0, 0, 0, SUM(r.amount), 0
            FROM refunds r JOIN orders o ON o.id = r.order_id LEFT JOIN attribution_touches t ON t.id = o.attribution_touch_id
           WHERE r.status = 'COMPLETED' AND r.completed_at >= ${s} AND r.completed_at < ${e} GROUP BY 1, 2
          UNION ALL
          SELECT channel, campaign, 0, 0, 0, 0, 0, 0, 0, SUM(amount) FROM ad_spend WHERE spend_date = ${day} GROUP BY channel, campaign
        ) x GROUP BY channel, campaign`;

      await tx.$executeRaw`DELETE FROM analytics_daily_course WHERE day = ${day}`;
      await tx.$executeRaw`
        INSERT INTO analytics_daily_course (day, course_id, page_views, unique_visitors, engaged_seconds, signups, checkouts, paid_orders, failed_payments,
                                            abandoned_checkouts, revenue, refunds, new_enrollments, completions, active_students, computed_at)
        SELECT ${day}, course_id, SUM(pv), SUM(uv), SUM(eng), SUM(su), SUM(co), SUM(paid), SUM(failed), SUM(aband), SUM(rev), SUM(ref), SUM(enr), SUM(comp), SUM(act), UTC_TIMESTAMP(3) FROM (
          SELECT course_id, SUM(event_name = 'page_view') AS pv, COUNT(DISTINCT IF(event_name = 'page_view', anonymous_id, NULL)) AS uv,
                 COALESCE(SUM(IF(event_name = 'page_leave', engaged_ms, 0)), 0) DIV 1000 AS eng, 0 AS su, 0 AS co, 0 AS paid, 0 AS failed, 0 AS aband, 0 AS rev, 0 AS ref, 0 AS enr, 0 AS comp, 0 AS act
            FROM analytics_events WHERE course_id IS NOT NULL AND occurred_at >= ${s} AND occurred_at < ${e} GROUP BY course_id
          UNION ALL
          SELECT ev.course_id, 0, 0, 0, COUNT(DISTINCT u.id), 0, 0, 0, 0, 0, 0, 0, 0, 0
            FROM users u
            JOIN analytics_events ev ON ev.course_id IS NOT NULL AND ev.event_name = 'page_view'
                 AND (ev.user_id = u.id OR ev.anonymous_id IN (SELECT anonymous_id FROM attribution_touches WHERE user_id = u.id))
           WHERE u.role = 'STUDENT' AND u.created_at >= ${s} AND u.created_at < ${e} GROUP BY ev.course_id
          UNION ALL
          SELECT course_id, 0, 0, 0, 0, COUNT(*), 0, 0, 0, 0, 0, 0, 0, 0 FROM orders WHERE created_at >= ${s} AND created_at < ${e} GROUP BY course_id
          UNION ALL
          SELECT course_id, 0, 0, 0, 0, 0, COUNT(*), 0, 0, SUM(total_amount), 0, 0, 0, 0 FROM orders WHERE paid_at >= ${s} AND paid_at < ${e} GROUP BY course_id
          UNION ALL
          SELECT o.course_id, 0, 0, 0, 0, 0, 0, COUNT(*), 0, 0, 0, 0, 0, 0 FROM payments p JOIN orders o ON o.id = p.order_id
           WHERE p.status IN ('FAILED', 'CANCELLED', 'EXPIRED') AND COALESCE(p.failed_at, p.updated_at) >= ${s} AND COALESCE(p.failed_at, p.updated_at) < ${e} GROUP BY o.course_id
          UNION ALL
          SELECT course_id, 0, 0, 0, 0, 0, 0, 0, COUNT(*), 0, 0, 0, 0, 0 FROM orders
           WHERE (status = 'EXPIRED' AND expired_at >= ${s} AND expired_at < ${e}) OR (status = 'CANCELLED' AND cancelled_at >= ${s} AND cancelled_at < ${e}) GROUP BY course_id
          UNION ALL
          SELECT o.course_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, SUM(r.amount), 0, 0, 0 FROM refunds r JOIN orders o ON o.id = r.order_id
           WHERE r.status = 'COMPLETED' AND r.completed_at >= ${s} AND r.completed_at < ${e} GROUP BY o.course_id
          UNION ALL
          SELECT course_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, COUNT(*), 0, 0 FROM enrollments WHERE granted_at >= ${s} AND granted_at < ${e} GROUP BY course_id
          UNION ALL
          SELECT course_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, COUNT(*), 0 FROM enrollments WHERE completed_at >= ${s} AND completed_at < ${e} GROUP BY course_id
          UNION ALL
          SELECT course_id, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, COUNT(DISTINCT user_id) FROM lesson_progress WHERE last_viewed_at >= ${s} AND last_viewed_at < ${e} GROUP BY course_id
        ) x GROUP BY course_id`;
    });
  }
}
