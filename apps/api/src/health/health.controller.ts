import { Controller, Get, HttpCode, Inject, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { Public } from '../common/auth/decorators';
import { PrismaService } from '../infra/prisma.service';
import { RedisService } from '../infra/redis';
import { OBJECT_STORAGE, type ObjectStorage } from '../ports/object-storage';

function within<T>(p: Promise<T>, ms = 2000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), ms)));
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** `/healthz` process up; `/readyz` dependencies reachable (Arch §11), used by the deploy script. */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller()
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
  ) {}

  @Get('healthz')
  @HttpCode(200)
  healthz() {
    return { status: 'ok' };
  }

  @Get('readyz')
  async readyz(@Res({ passthrough: true }) res: Response) {
    const check = async (fn: () => Promise<unknown>) => within(fn()).then(() => 'ok' as const, () => 'down' as const);
    const result = {
      mysql: await check(() => this.prisma.db.$queryRaw`SELECT 1`),
      redis: await check(() => this.redis.client.ping()),
      s3: await check(() => this.storage.ping()),
    };
    res.status(Object.values(result).every((v) => v === 'ok') ? 200 : 503);
    return result;
  }
}
