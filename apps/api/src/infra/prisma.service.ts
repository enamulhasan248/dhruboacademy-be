import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import { createPrismaClient, type PrismaClient } from '@shikhi/db';
import { ENV, type Env } from '../config/env';

/** Holds the one Prisma client. Reads: `prisma.db.<model>.find…`; writes only via withAudit(prisma.db, …). */
@Injectable()
export class PrismaService implements OnModuleDestroy {
  readonly db: PrismaClient;
  constructor(@Inject(ENV) env: Env) {
    this.db = createPrismaClient(env.DATABASE_URL, env.DB_POOL);
  }
  async onModuleDestroy() {
    await this.db.$disconnect();
  }
}
