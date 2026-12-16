import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma.service';
import { AppError } from '../errors';
import { RedisService } from '../../infra/redis';
import type { CourseResource, CourseRoleName } from './decorators';

const TTL_SECONDS = 60; // Arch §6: role cache 60 s, cleared when course_teachers changes
const key = (courseId: string, userId: string) => `crole:${courseId}:${userId}`;

/** Course-level role lookups (course_teachers + courses.course_admin_id), cached in Redis. */
@Injectable()
export class CourseAccessService {
  private readonly log = new Logger(CourseAccessService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** Course behind a resource id, or null when it doesn't exist. */
  async courseIdOf(resource: CourseResource, id: string): Promise<string | null> {
    const db = this.prisma.db;
    const pick = (r: { courseId: string | null } | null) => r?.courseId ?? null;
    switch (resource) {
      case 'course':
        return (await db.course.findUnique({ where: { id }, select: { id: true } }))?.id ?? null;
      case 'node':
        return pick(await db.contentNode.findUnique({ where: { id }, select: { courseId: true } }));
      case 'quiz':
        return pick(await db.quiz.findUnique({ where: { id }, select: { courseId: true } }));
      case 'question': {
        const q = await db.quizQuestion.findUnique({ where: { id }, select: { quiz: { select: { courseId: true } } } });
        return q?.quiz.courseId ?? null;
      }
      case 'media':
        return pick(await db.mediaAsset.findUnique({ where: { id }, select: { courseId: true } }));
      case 'coupon':
        return pick(await db.coupon.findUnique({ where: { id }, select: { courseId: true } }));
    }
  }

  async roleOf(userId: string, courseId: string): Promise<CourseRoleName | null> {
    const cached = await this.redis.client.get(key(courseId, userId)).catch(() => null);
    if (cached) return cached === 'NONE' ? null : (cached as CourseRoleName);
    const course = await this.prisma.db.course.findFirst({
      where: { id: courseId, deletedAt: null },
      select: { courseAdminId: true, teachers: { where: { userId, status: 'ACTIVE' }, select: { id: true } } },
    });
    const role: CourseRoleName | null = !course
      ? null
      : course.courseAdminId === userId
        ? 'COURSE_ADMIN'
        : course.teachers.length
          ? 'TEACHER'
          : null;
    await this.redis.client.set(key(courseId, userId), role ?? 'NONE', 'EX', TTL_SECONDS).catch((e) => this.log.warn(`role cache: ${e}`));
    return role;
  }

  /**
   * X-03 / X-04: the DB decides (fn_can_access_node). Returns 'OK' or a deny reason:
   * NODE_NOT_FOUND, NODE_NOT_VISIBLE, LOGIN_REQUIRED, NOT_ENROLLED, USER_NOT_ACTIVE.
   */
  async canAccessNode(userId: string | null, nodeId: string): Promise<string> {
    const [row] = await this.prisma.db.$queryRaw<{ r: string | null }[]>`SELECT fn_can_access_node(${userId}, ${nodeId}) AS r`;
    return row?.r ?? 'NODE_NOT_FOUND';
  }

  /** Deny reason → API error (error-codes.md: hidden = 404, paywall = 403 NOT_ENROLLED). */
  static denyError(reason: string): AppError {
    if (reason === 'USER_NOT_ACTIVE') return new AppError('USER_NOT_ACTIVE');
    if (reason === 'LOGIN_REQUIRED' || reason === 'NOT_ENROLLED') return new AppError('NOT_ENROLLED');
    return new AppError('NOT_FOUND');
  }

  /** Call after any course_teachers / course admin change. */
  async bust(courseId: string) {
    try {
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.client.scan(cursor, 'MATCH', `crole:${courseId}:*`, 'COUNT', 200);
        if (keys.length) await this.redis.client.del(...keys);
        cursor = next;
      } while (cursor !== '0');
    } catch (e) {
      this.log.warn(`role cache bust failed for ${courseId}: ${e}`); // entries still expire within 60 s
    }
  }
}
