import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, type Type } from '@nestjs/common';
import type { Job } from 'bullmq';
import { reportError } from '../common/observability';
import { JobRegistry } from './job-registry';
import { QUEUES, type QueueName } from './queues';

function processorFor(queue: QueueName): Type<WorkerHost> {
  @Processor(queue)
  class QueueProcessor extends WorkerHost {
    private readonly log = new Logger(`queue:${queue}`);
    constructor(@Inject(JobRegistry) private readonly registry: JobRegistry) {
      super();
    }
    process(job: Job) {
      return this.registry.dispatch(queue, job);
    }
    @OnWorkerEvent('failed')
    onFailed(job: Job | undefined, err: Error) {
      if (!job) return;
      const final = job.attemptsMade >= (job.opts.attempts ?? 1);
      // Final failures stay in the failed set (dead-letter list, admin retry) and alert Sentry.
      if (final) {
        this.log.error(`dead-letter ${job.name} id=${job.id}: ${err.message}`);
        reportError(err, { queue, job: job.name, jobId: job.id });
      }
      else this.log.warn(`retry ${job.name} id=${job.id} attempt ${job.attemptsMade}: ${err.message}`);
    }
  }
  return QueueProcessor;
}

export const PROCESSORS = QUEUES.map(processorFor);
