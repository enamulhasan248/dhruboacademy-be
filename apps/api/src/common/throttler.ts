import { Injectable, type ExecutionContext } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerLimitDetail, type ThrottlerStorage } from '@nestjs/throttler';
import type { Request } from 'express';
import { RedisService } from '../infra/redis';
import { AppError } from './errors';

/** Fixed-window counters in Redis, shared by every API process (pipeline step 3). */
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: RedisService) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, name: string) {
    try {
      return await this.count(key, ttl, limit, blockDuration, name);
    } catch {
      // Redis down: rate limits pause, requests still work (Arch §11 failure table).
      return { totalHits: 0, timeToExpire: 0, isBlocked: false, timeToBlockExpire: 0 };
    }
  }

  private async count(key: string, ttl: number, limit: number, blockDuration: number, name: string) {
    const r = this.redis.client;
    const hitKey = `rl:${name}:${key}`;
    const blockKey = `${hitKey}:blocked`;
    const blockedMs = await r.pttl(blockKey);
    if (blockedMs > 0) {
      return { totalHits: limit + 1, timeToExpire: Math.ceil(blockedMs / 1000), isBlocked: true, timeToBlockExpire: Math.ceil(blockedMs / 1000) };
    }
    const res = (await r.multi().incr(hitKey).pexpire(hitKey, ttl, 'NX').pttl(hitKey).exec()) as [unknown, number][];
    const hits = res[0][1];
    const pttl = res[2][1];
    const timeToExpire = Math.ceil(Math.max(pttl, 0) / 1000);
    if (hits > limit && blockDuration > 0) {
      await r.set(blockKey, '1', 'PX', blockDuration);
      return { totalHits: hits, timeToExpire, isBlocked: true, timeToBlockExpire: Math.ceil(blockDuration / 1000) };
    }
    return { totalHits: hits, timeToExpire, isBlocked: hits > limit, timeToBlockExpire: hits > limit ? timeToExpire : 0 };
  }
}

@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, unknown>) {
    return (req as unknown as Request).ip ?? 'unknown';
  }
  protected async throwThrottlingException(_: ExecutionContext, detail: ThrottlerLimitDetail): Promise<void> {
    throw new AppError('RATE_LIMITED', { retryAfterSeconds: detail.timeToBlockExpire || detail.timeToExpire });
  }
}
