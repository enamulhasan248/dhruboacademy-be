import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { QueueName } from './queues';

/** All queues by name (producers: outbox relay, schedules, admin retry). */
@Injectable()
export class QueuesService {
  private readonly byName: Record<QueueName, Queue>;
  constructor(
    @InjectQueue('email') email: Queue,
    @InjectQueue('payments') payments: Queue,
    @InjectQueue('media') media: Queue,
    @InjectQueue('analytics') analytics: Queue,
    @InjectQueue('maintenance') maintenance: Queue,
    @InjectQueue('meta') meta: Queue,
  ) {
    this.byName = { email, payments, media, analytics, maintenance, meta };
  }
  get(name: QueueName): Queue {
    return this.byName[name];
  }
  all(): Queue[] {
    return Object.values(this.byName);
  }
}
