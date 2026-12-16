import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import type { QueueName } from './queues';

export type JobHandler = (job: Job) => Promise<unknown>;
export interface Schedule {
  /** Fixed scheduler id, so a second worker never doubles the schedule (Arch §9). */
  id: string;
  queue: QueueName;
  every?: number; // ms
  pattern?: string; // cron, Asia/Dhaka
}

/**
 * Modules register their job handlers and schedules here (onModuleInit); processors dispatch by job name.
 * Every handler must be safe to run twice.
 */
@Injectable()
export class JobRegistry {
  private readonly handlers = new Map<string, JobHandler>();
  readonly schedules: Schedule[] = [];

  handle(queue: QueueName, name: string, fn: JobHandler) {
    const k = `${queue}:${name}`;
    if (this.handlers.has(k)) throw new Error(`duplicate job handler ${k}`);
    this.handlers.set(k, fn);
  }

  /** A scheduled job: its handler is registered under the schedule id as job name. */
  schedule(s: Schedule, fn: JobHandler) {
    this.handle(s.queue, s.id, fn);
    this.schedules.push(s);
  }

  dispatch(queue: QueueName, job: Job) {
    const fn = this.handlers.get(`${queue}:${job.name}`);
    if (!fn) throw new Error(`no handler for ${queue}:${job.name}`);
    return fn(job);
  }
}
