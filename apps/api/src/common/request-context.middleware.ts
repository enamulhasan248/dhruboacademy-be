import { Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { Locale } from './request-context';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

export function pickLocale(req: Pick<Request, 'get' | 'cookies'>): Locale {
  const explicit = req.get('x-locale') ?? req.cookies?.NEXT_LOCALE;
  if (explicit === 'bn' || explicit === 'en') return explicit;
  return /^\s*bn\b/i.test(req.get('accept-language') ?? '') ? 'bn' : 'en';
}

/** Pipeline step 2 (Arch §4): request id, locale. Real client IP = req.ip via `trust proxy` (main.ts). */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const given = req.get('x-request-id');
    req.requestId = given && SAFE_ID.test(given) ? given : randomUUID();
    req.locale = pickLocale(req);
    res.setHeader('x-request-id', req.requestId);
    next();
  }
}
