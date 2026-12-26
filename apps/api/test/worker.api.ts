import { Test } from '@nestjs/testing';
import { withSystem, type PrismaClient } from '@shikhi/db';
import type { INestApplicationContext } from '@nestjs/common';
import { loadEnv } from '../src/config/env';
import { PrismaService } from '../src/infra/prisma.service';
import { JobRegistry } from '../src/jobs/job-registry';
import { OutboxRelay } from '../src/jobs/outbox-relay';
import { QueuesService } from '../src/jobs/queues.service';
import { OpsService } from '../src/modules/ops/ops.service';
import { WorkerModule } from '../src/worker.module';

let ctx: INestApplicationContext;
let prisma: PrismaClient;
let relay: OutboxRelay;
let queues: QueuesService;

beforeAll(async () => {
  const ref = await Test.createTestingModule({ imports: [WorkerModule.forRoot(loadEnv())] })
    .overrideProvider(OutboxRelay)
    .useFactory({ factory: (p: PrismaService, q: QueuesService) => Object.assign(new OutboxRelay(p, q), { autoStart: false }), inject: [PrismaService, QueuesService] })
    .compile();
  ctx = await ref.init();
  prisma = ctx.get(PrismaService).db;
  relay = ctx.get(OutboxRelay);
  queues = ctx.get(QueuesService);
  // Processors are running; keep test jobs out of their way.
  await Promise.all(queues.all().map((q) => q.pause()));
});
afterAll(async () => {
  await Promise.all(queues.all().map((q) => q.obliterate({ force: true })));
  await ctx.close();
});

const outbox = (eventType: string) =>
  withSystem(prisma, 'test', (tx) =>
    tx.outboxEvent.create({ data: { aggregateType: 'test', aggregateId: 'a1', eventType, payload: { hello: 'world' } } }),
  );

it('relays PENDING rows to their queue with jobId = outbox id, once', async () => {
  const row = await outbox('USER_REGISTERED');
  const bad = await outbox('NO_SUCH_EVENT');
  while ((await relay.relayOnce()) > 0); // drain (other suites leave pending rows)

  const job = await queues.get('email').getJob(`outbox-${row.id}`);
  expect(job?.name).toBe('USER_REGISTERED');
  expect(job?.data).toMatchObject({ outboxId: String(row.id), payload: { hello: 'world' } });
  expect(job?.opts.attempts).toBe(5);
  expect((await queues.get('meta').getJob(`outbox-${row.id}`))?.name).toBe('USER_REGISTERED'); // also reported to Meta (D-060)

  const after = await prisma.outboxEvent.findUnique({ where: { id: row.id } });
  expect(after?.status).toBe('PUBLISHED');
  expect((await prisma.outboxEvent.findUnique({ where: { id: bad.id } }))?.status).toBe('FAILED');

  // A second pass finds nothing new; re-adding the same jobId is a no-op either way.
  await relay.relayOnce();
  expect(await queues.get('email').getJobCountByTypes('waiting', 'paused')).toBeGreaterThanOrEqual(1);
  const jobs = (await queues.get('email').getJobs(['waiting', 'paused'])).filter((j) => j.id === `outbox-${row.id}`);
  expect(jobs).toHaveLength(1);
});

it('registry dispatches by queue and job name and refuses duplicates', async () => {
  const registry = ctx.get(JobRegistry);
  const seen: string[] = [];
  registry.handle('maintenance', 'test.job', async (j) => seen.push(j.name));
  await registry.dispatch('maintenance', { name: 'test.job' } as never);
  expect(seen).toEqual(['test.job']);
  expect(() => registry.handle('maintenance', 'test.job', async () => 0)).toThrow(/duplicate/);
  expect(() => registry.dispatch('maintenance', { name: 'missing' } as never)).toThrow(/no handler/);
});

it('a job failing past its retries lands in the dead-letter list and can be retried from the admin side', async () => {
  const q = queues.get('maintenance');
  await q.resume();
  try {
    const job = await q.add('no-such-job', {}, { attempts: 1, removeOnFail: false });
    for (let i = 0; i < 50 && !(await job.isFailed()); i++) await new Promise((r) => setTimeout(r, 100));
    expect(await job.isFailed()).toBe(true); // no handler registered → final failure
    const ops = ctx.get(OpsService);
    expect((await ops.jobs()).deadLetter.map((j) => j.id)).toContain(job.id);
    const r = await ops.retry('maintenance', job.id!);
    expect(r.state).not.toBe('failed');
    await expect(ops.retry('nope', job.id!)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  } finally {
    await q.pause();
  }
});
