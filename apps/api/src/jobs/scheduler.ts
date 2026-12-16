import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { JobRegistry } from './job-registry';
import { QUEUE_DEFAULTS, TIME_ZONE } from './queues';
import { QueuesService } from './queues.service';

/** Upserts every registered schedule under its fixed id (Arch §9 Schedule, Asia/Dhaka). */
@Injectable()
export class Scheduler implements OnApplicationBootstrap {
  private readonly log = new Logger(Scheduler.name);
  constructor(
    private readonly registry: JobRegistry,
    private readonly queues: QueuesService,
  ) {}

  async onApplicationBootstrap() {
    for (const s of this.registry.schedules) {
      const repeat = s.every ? { every: s.every } : { pattern: s.pattern!, tz: TIME_ZONE };
      await this.queues.get(s.queue).upsertJobScheduler(s.id, repeat, { name: s.id, opts: QUEUE_DEFAULTS[s.queue] });
      this.log.log(`scheduled ${s.queue}:${s.id} ${s.every ? `every ${s.every} ms` : s.pattern}`);
    }
  }
}
