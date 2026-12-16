import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../errors';
import { CourseAccessService } from './course-access.service';
import { COURSE_ROLE, type CourseRoleRule } from './decorators';

/** Pipeline step 5b: course role for the course behind a route param. Misses answer 404 (D-011). */
@Injectable()
export class CourseRoleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: CourseAccessService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const rule = this.reflector.getAllAndOverride<CourseRoleRule>(COURSE_ROLE, [context.getHandler(), context.getClass()]);
    if (!rule) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const user = req.user;
    if (!user) throw new AppError('UNAUTHORIZED');
    const raw = req.params[rule.param] ?? (req.body as Record<string, unknown> | undefined)?.[rule.param];
    const id = typeof raw === 'string' ? raw : undefined;
    const courseId = id ? await this.access.courseIdOf(rule.resource, id) : null;
    if (!courseId) throw new AppError('NOT_FOUND');
    if (user.role === 'PLATFORM_ADMIN') return true;
    const role = await this.access.roleOf(user.id, courseId);
    const ok = rule.role === 'TEACHER' ? role !== null : role === 'COURSE_ADMIN';
    if (!ok) throw new AppError('NOT_FOUND');
    return true;
  }
}
