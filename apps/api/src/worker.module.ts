import { Module, type DynamicModule } from '@nestjs/common';
import { DOMAIN_MODULES } from './app.module';
import type { Env } from './config/env';
import { InfraModule } from './infra/infra.module';
import { OutboxRelay } from './jobs/outbox-relay';
import { PROCESSORS } from './jobs/processors';
import { QueueModule } from './jobs/queue.module';
import { Scheduler } from './jobs/scheduler';
import { PortsModule } from './ports/ports.module';

/** Worker process: same modules as the API, plus processors, the outbox relay and the schedule. No HTTP. */
@Module({})
export class WorkerModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerModule,
      imports: [InfraModule.forRoot(env), PortsModule, QueueModule, ...DOMAIN_MODULES],
      providers: [...PROCESSORS, OutboxRelay, Scheduler],
    };
  }
}
