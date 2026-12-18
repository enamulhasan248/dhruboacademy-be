import { Injectable, type NestMiddleware } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SAFE_ID = /^[A-Za-z0-9._-]{8,64}$/;

/** Pipeline step 2 (Arch §4): request id, locale (always English). Real client IP = req.ip via `trust proxy` (main.ts). */
@Injectable()
export class RequestContextMiddleware implements NestMiddleware {
  use(req: Request, res: Response, next: NextFunction) {
    const given = req.get('x-request-id');
    req.requestId = given && SAFE_ID.test(given) ? given : randomUUID();
    req.locale = 'en'; // Bangla was removed from the platform (2026-12-18)
    res.setHeader('x-request-id', req.requestId);
    next();
  }
}
