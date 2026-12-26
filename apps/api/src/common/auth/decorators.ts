import { SetMetadata } from '@nestjs/common';
import type { PermissionKey } from '@shikhi/shared';
import type { Request } from 'express';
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
/** Course-level role on the course behind a route param (CourseRoleGuard). Platform admins pass here; @Perm keeps them out of the studio (D-056). */
export const CourseRole = (role: CourseRoleName, param = 'courseId', resource: CourseResource = 'course') =>
  SetMetadata(COURSE_ROLE, { role, param, resource } satisfies CourseRoleRule);

export const PERM = 'perm';
export type PermRule = { any: boolean; keys: PermissionKey[] | ((req: Request) => PermissionKey[]) };
/** Menu permissions the route needs, all of them (PermissionGuard). The Super Admin has every `admin.*` key. */
export const Perm = (...keys: PermissionKey[]) => SetMetadata(PERM, { any: false, keys } satisfies PermRule);
/** At least one of these menu permissions. */
export const PermAny = (...keys: PermissionKey[]) => SetMetadata(PERM, { any: true, keys } satisfies PermRule);
/** Permissions that depend on the request (e.g. which site page, or a price in the body). */
export const PermFrom = (keys: (req: Request) => PermissionKey[]) => SetMetadata(PERM, { any: false, keys } satisfies PermRule);

export const SUPER_ADMIN = 'superAdmin';
/** Super Admin only (W3-32…35); anyone else gets 404. */
export const SuperAdmin = () => SetMetadata(SUPER_ADMIN, true);
