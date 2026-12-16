import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { AppError } from '../errors';
import type { AuthUser } from '../request-context';
import { IS_PUBLIC } from './decorators';

interface AccessClaims {
  sub: string;
  role: AuthUser['role'];
  sid: string;
}

/** Pipeline step 4: verifies the bearer access token (15 min JWT, Arch §6). */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<Request>();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    const header = req.get('authorization');
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    if (token) {
      try {
        const c = await this.jwt.verifyAsync<AccessClaims>(token);
        req.user = { id: c.sub, role: c.role, sessionId: c.sid };
      } catch {
        if (!isPublic) throw new AppError('UNAUTHORIZED');
      }
    }
    if (!isPublic && !req.user) throw new AppError('UNAUTHORIZED');
    return true;
  }
}
