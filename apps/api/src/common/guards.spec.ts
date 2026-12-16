import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CourseAccessService } from './auth/course-access.service';
import { CourseRoleGuard } from './auth/course-role.guard';
import { COURSE_ROLE, ROLES, type CourseRoleRule } from './auth/decorators';
import { RolesGuard } from './auth/roles.guard';
import type { AuthUser } from './request-context';

const ctxWith = (req: object): ExecutionContext =>
  ({ switchToHttp: () => ({ getRequest: () => req }), getHandler: () => null, getClass: () => null }) as unknown as ExecutionContext;

const reflectorReturning = (key: string, value: unknown) =>
  ({ getAllAndOverride: (k: string) => (k === key ? value : undefined) }) as unknown as Reflector;

const user = (role: AuthUser['role']): AuthUser => ({ id: 'u1', role, sessionId: 's1' });

describe('RolesGuard', () => {
  const guard = new RolesGuard(reflectorReturning(ROLES, ['PLATFORM_ADMIN']));
  it('passes the role, hides the route from others (404), 401 when anonymous', () => {
    expect(guard.canActivate(ctxWith({ user: user('PLATFORM_ADMIN') }))).toBe(true);
    expect(() => guard.canActivate(ctxWith({ user: user('TEACHER') }))).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    expect(() => guard.canActivate(ctxWith({}))).toThrow(expect.objectContaining({ code: 'UNAUTHORIZED' }));
  });
  it('routes without @Roles are open to any signed-in user', () => {
    expect(new RolesGuard(reflectorReturning(ROLES, undefined)).canActivate(ctxWith({}))).toBe(true);
  });
});

describe('CourseRoleGuard', () => {
  const access = (role: 'TEACHER' | 'COURSE_ADMIN' | null, courseId: string | null = 'c1') =>
    ({ courseIdOf: jest.fn(async () => courseId), roleOf: jest.fn(async () => role) }) as unknown as CourseAccessService;
  const rule = (role: CourseRoleRule['role']): CourseRoleRule => ({ role, param: 'id', resource: 'node' });
  const req = (role: AuthUser['role']) => ({ user: user(role), params: { id: 'n1' }, body: {} });
  const run = (r: CourseRoleRule, a: CourseAccessService, q: object) => new CourseRoleGuard(reflectorReturning(COURSE_ROLE, r), a).canActivate(ctxWith(q));

  it('teacher rule: any course role passes; none → 404', async () => {
    await expect(run(rule('TEACHER'), access('TEACHER'), req('TEACHER'))).resolves.toBe(true);
    await expect(run(rule('TEACHER'), access('COURSE_ADMIN'), req('TEACHER'))).resolves.toBe(true);
    await expect(run(rule('TEACHER'), access(null), req('STUDENT'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('course admin rule refuses a plain teacher', async () => {
    await expect(run(rule('COURSE_ADMIN'), access('TEACHER'), req('TEACHER'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('platform admin passes without a course role, but not for a missing resource', async () => {
    await expect(run(rule('COURSE_ADMIN'), access(null), req('PLATFORM_ADMIN'))).resolves.toBe(true);
    await expect(run(rule('COURSE_ADMIN'), access(null, null), req('PLATFORM_ADMIN'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
