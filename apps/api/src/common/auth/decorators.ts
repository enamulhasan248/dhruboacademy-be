import { SetMetadata } from '@nestjs/common';
import type { AuthUser } from '../request-context';

export const IS_PUBLIC = 'isPublic';
/** Route needs no access token (pipeline step 4). A token, if sent and valid, still sets req.user. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const ROLES = 'roles';
/** Platform roles allowed on the route (pipeline step 5, RolesGuard). */
export const Roles = (...roles: AuthUser['role'][]) => SetMetadata(ROLES, roles);

export type CourseRoleName = 'TEACHER' | 'COURSE_ADMIN';
export type CourseResource = 'course' | 'node' | 'quiz' | 'question' | 'media' | 'coupon';
export interface CourseRoleRule {
  role: CourseRoleName;
  /** Route param holding the id, e.g. 'courseId' or 'id'. */
  param: string;
  /** What that id points at; the guard resolves its course. */
  resource: CourseResource;
}
export const COURSE_ROLE = 'courseRole';
/** Course-level role on the course behind a route param (CourseRoleGuard). Platform admins always pass. */
export const CourseRole = (role: CourseRoleName, param = 'courseId', resource: CourseResource = 'course') =>
  SetMetadata(COURSE_ROLE, { role, param, resource } satisfies CourseRoleRule);
