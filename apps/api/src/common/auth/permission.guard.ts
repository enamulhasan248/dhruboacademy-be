import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionKey } from '@shikhi/shared';
import type { Request } from 'express';
import { AppError } from '../errors';
import { PermissionsService } from '../../modules/permissions/permissions.service';
import { PERM, SUPER_ADMIN, type PermRule } from './decorators';

/**
 * Pipeline step 5c: menu permissions (W3-32…35), after the platform and course role guards, so a teacher
 * needs both the permission and the course role. Checked on every request from the database, so a change
 * applies on the person's next request. A missing view permission answers 404 like any hidden page
 * (D-011); a missing action on a page they can see answers PERMISSION_DENIED.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly perms: PermissionsService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const targets = [context.getHandler(), context.getClass()];
    const rule = this.reflector.getAllAndOverride<PermRule>(PERM, targets);
    const superOnly = this.reflector.getAllAndOverride<boolean>(SUPER_ADMIN, targets);
    if (!rule && !superOnly) return true;
    const req = context.switchToHttp().getRequest<Request>();
    if (!req.user) throw new AppError('UNAUTHORIZED');
    const who = await this.perms.access(req.user.id);
    if (superOnly && who.isSuperAdmin) return true;
    if (superOnly || !rule) throw new AppError('NOT_FOUND');
    const keys = typeof rule.keys === 'function' ? rule.keys(req) : rule.keys;
    const ok = rule.any ? keys.some((k) => this.perms.allows(who, k)) : keys.every((k) => this.perms.allows(who, k));
    if (ok) return true;
    throw new AppError(keys.every((k: PermissionKey) => k.endsWith('.view')) ? 'NOT_FOUND' : 'PERMISSION_DENIED');
  }
}
