import { Injectable, SetMetadata, UseInterceptors, applyDecorators, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request, Response } from 'express';
import { from, of, type Observable } from 'rxjs';
import { catchError, mergeMap } from 'rxjs/operators';
import { RedisService } from '../infra/redis';
import { AppError } from './errors';

const TTL_SECONDS = 24 * 3600; // Arch §4 Concurrency
const KEY = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Idempotency-Key on payment-starting and refund routes: a repeat with the same key gets the first response;
 * a repeat while the first is still running gets 409 IDEMPOTENCY_IN_PROGRESS. Errors are not cached (retry is fine).
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(private readonly redis: RedisService) {}

  async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    const given = req.get('idempotency-key');
    if (!given || !KEY.test(given)) throw new AppError('VALIDATION_FAILED', { fields: { 'idempotency-key': given ? 'INVALID' : 'REQUIRED' } });
    const key = `idem:${req.user?.id ?? 'anon'}:${req.method}:${req.route?.path ?? req.path}:${given}`;
    const r = this.redis.client;
    const claimed = await r.set(key, JSON.stringify({ state: 'running' }), 'EX', TTL_SECONDS, 'NX');
    if (!claimed) {
      const prior = JSON.parse((await r.get(key)) ?? '{"state":"running"}') as { state: string; status?: number; body?: unknown };
      if (prior.state !== 'done') throw new AppError('IDEMPOTENCY_IN_PROGRESS');
      res.status(prior.status!);
      res.setHeader('idempotent-replayed', 'true');
      return of(prior.body);
    }
    return next.handle().pipe(
      mergeMap((body) => from(r.set(key, JSON.stringify({ state: 'done', status: res.statusCode, body }), 'EX', TTL_SECONDS).then(() => body))),
      catchError((e) => from(r.del(key).then(() => Promise.reject(e)))),
    );
  }
}

export const IDEMPOTENT = 'idempotent';
/** `@Idempotent()` on a route: requires the Idempotency-Key header. */
export const Idempotent = () => applyDecorators(SetMetadata(IDEMPOTENT, true), UseInterceptors(IdempotencyInterceptor));
