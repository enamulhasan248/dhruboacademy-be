import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { withSystem } from '@shikhi/db';
import { PrismaService } from '../infra/prisma.service';
import { OUTBOX_ROUTES, QUEUE_DEFAULTS } from './queues';
import { QueuesService } from './queues.service';

const INTERVAL_MS = 2000; // Arch §9
const BATCH = 100;

interface OutboxRow {
  id: bigint;
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  payload: unknown;
}

/**
 * Moves PENDING outbox rows to their queue (jobId = outbox id, so a re-add is a no-op) and marks them PUBLISHED,
 * in one transaction: if Redis is down the add fails, the transaction rolls back and the rows wait.
 */
@Injectable()
export class OutboxRelay implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger(OutboxRelay.name);
  private timer?: NodeJS.Timeout;
  private stopped = false;
  autoStart = true;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queues: QueuesService,
  ) {}

  onApplicationBootstrap() {
    if (this.autoStart) this.loop();
  }

  onApplicationShutdown() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  private loop = async () => {
    try {
      while (!this.stopped && (await this.relayOnce()) === BATCH);
    } catch (e) {
      this.log.warn(`relay paused: ${(e as Error).message}`);
    }
    if (!this.stopped) this.timer = setTimeout(this.loop, INTERVAL_MS);
  };

  /** One batch; returns how many rows it handled. */
  relayOnce(): Promise<number> {
    return withSystem(this.prisma.db, 'outbox-relay', async (tx) => {
      const rows = await tx.$queryRaw<OutboxRow[]>`
        SELECT id, event_type AS eventType, aggregate_type AS aggregateType, aggregate_id AS aggregateId, payload
          FROM outbox_events
         WHERE status = 'PENDING' AND available_at <= UTC_TIMESTAMP(3)
         ORDER BY id LIMIT ${BATCH} FOR UPDATE SKIP LOCKED`;
      const published: bigint[] = [];
      const unroutable: bigint[] = [];
      for (const r of rows) {
        const queues = OUTBOX_ROUTES[r.eventType];
        if (!queues) {
          unroutable.push(r.id);
          continue;
        }
        const payload = typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload;
        for (const queue of queues)
          await this.queues.get(queue).add(
            r.eventType,
            { outboxId: String(r.id), aggregateType: r.aggregateType, aggregateId: r.aggregateId, payload },
            { ...QUEUE_DEFAULTS[queue], jobId: `outbox-${r.id}` },
          );
        published.push(r.id);
      }
      const now = new Date();
      if (published.length)
        await tx.outboxEvent.updateMany({ where: { id: { in: published } }, data: { status: 'PUBLISHED', publishedAt: now, attempts: { increment: 1 } } });
      if (unroutable.length)
        await tx.outboxEvent.updateMany({ where: { id: { in: unroutable } }, data: { status: 'FAILED', lastError: 'no queue for event type' } });
      return rows.length;
    });
  }
}
