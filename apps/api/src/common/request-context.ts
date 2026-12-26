import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuditContext } from '@shikhi/db';
import type { Request } from 'express';

export type Locale = 'en' | 'bn';
export interface AuthUser {
  id: string;
  role: 'STUDENT' | 'TEACHER' | 'PLATFORM_ADMIN';
  sessionId: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      locale: Locale;
      user?: AuthUser;
    }
  }
}

/** Everything a service needs to open withAudit() for this request. */
export interface RequestCtx extends AuditContext {
  locale: Locale;
  user?: AuthUser;
  /** Raw browser cookies; check a value before using it. */
  cookies?: Record<string, unknown>;
}

export function ctxOf(req: Request): RequestCtx {
  return {
    userId: req.user?.id ?? null,
    role: req.user?.role ?? null,
    requestId: req.requestId,
    ip: req.ip ?? null,
    userAgent: req.get('user-agent')?.slice(0, 512) ?? null,
    source: 'api',
    locale: req.locale,
    user: req.user,
    cookies: req.cookies,
  };
}

/** `@Ctx() ctx: RequestCtx` in a controller; pass it to the service. */
export const Ctx = createParamDecorator((_: unknown, c: ExecutionContext) => ctxOf(c.switchToHttp().getRequest()));
