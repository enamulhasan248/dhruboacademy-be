import type { Prisma } from '@shikhi/db';

export interface OutboxInput {
  eventType: string; // routed in jobs/queues.ts OUTBOX_ROUTES
  aggregateType: string;
  aggregateId: string;
  payload?: Record<string, unknown>;
  dedupeKey?: string;
}

/** Side effect written in the caller's transaction (Arch §1 #3); the worker relays it. Never put secrets in payload. */
export function enqueue(tx: Prisma.TransactionClient, e: OutboxInput) {
  return tx.outboxEvent.create({
    data: { eventType: e.eventType, aggregateType: e.aggregateType, aggregateId: e.aggregateId, payload: (e.payload ?? {}) as Prisma.InputJsonValue, dedupeKey: e.dedupeKey },
  });
}
