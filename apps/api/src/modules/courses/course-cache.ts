import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@shikhi/db';
import type { Job } from 'bullmq';
import { ENV, type Env } from '../../config/env';
import { RedisService } from '../../infra/redis';
import { JobRegistry } from '../../jobs/job-registry';
import { enqueue } from '../notifications/outbox';

export const outlineKey = (courseId: string) => `outline:${courseId}`;

/**
 * Public caches of a course (Arch §8): Redis outline (10 min) and the web's ISR tags `course:<id>` + `catalog`.
 * `changed()` runs inside the write's transaction (outbox), so the web is told even if the API dies right after.
 */
@Injectable()
export class CourseCache implements OnModuleInit {
  private readonly log = new Logger(CourseCache.name);
  constructor(
    private readonly redis: RedisService,
    private readonly registry: JobRegistry,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit() {
    const run = (j: Job<{ aggregateId: string }>) => this.purge(j.data.aggregateId);
    this.registry.handle('maintenance', 'COURSE_CHANGED', run);
    this.registry.handle('maintenance', 'COURSE_PUBLISHED', run);
  }

  changed(tx: Prisma.TransactionClient, courseId: string, eventType: 'COURSE_CHANGED' | 'COURSE_PUBLISHED' = 'COURSE_CHANGED') {
    return enqueue(tx, { eventType, aggregateType: 'course', aggregateId: courseId });
  }

  /** Right after commit in the API, so its own next read is fresh; the job repeats it and tells the web. */
  async dropOutline(courseId: string) {
    await this.redis.client.del(outlineKey(courseId)).catch((e) => this.log.warn(`outline cache: ${e}`));
  }

  async purge(courseId: string) {
    await this.dropOutline(courseId);
    if (!this.env.WEB_REVALIDATE_URL || !this.env.WEB_REVALIDATE_SECRET) return 'no-web-hook';
    const res = await fetch(this.env.WEB_REVALIDATE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-revalidate-secret': this.env.WEB_REVALIDATE_SECRET },
      body: JSON.stringify({ tags: [`course:${courseId}`, 'catalog'] }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`web revalidate ${res.status}`); // retried by the queue
    return 'revalidated';
  }
}
