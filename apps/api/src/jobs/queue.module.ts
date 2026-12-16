import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ENV, type Env } from '../config/env';
import { redisOptions } from '../infra/infra.module';
import { JobRegistry } from './job-registry';
import { QUEUES } from './queues';
import { QueuesService } from './queues.service';

/** Queue producers + the handler registry. Both processes import it; only the worker adds processors. */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({ inject: [ENV], useFactory: (env: Env) => ({ connection: redisOptions(env.REDIS_URL) }) }),
    BullModule.registerQueue(...QUEUES.map((name) => ({ name }))),
  ],
  providers: [JobRegistry, QueuesService],
  exports: [JobRegistry, QueuesService, BullModule],
})
export class QueueModule {}
