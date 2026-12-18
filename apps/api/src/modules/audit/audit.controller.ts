import { Controller, Get, Injectable, Module, Param, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@shikhi/db';
import { Type } from 'class-transformer';
import { IsDate, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { CourseRole, Perm, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { PageQuery, pageOf, skipTake } from '../../common/pagination';
import { PrismaService } from '../../infra/prisma.service';

export class AuditQuery extends PageQuery {
  @IsOptional() @IsString() @MaxLength(64) table?: string;
  @IsOptional() @IsUUID() actor?: string;
  @IsOptional() @IsIn(['USER', 'SYSTEM', 'DB_DIRECT']) actorType?: 'USER' | 'SYSTEM' | 'DB_DIRECT';
  @IsOptional() @IsString() @MaxLength(64) action?: string;
  @IsOptional() @Type(() => Date) @IsDate() from?: Date;
  @IsOptional() @Type(() => Date) @IsDate() to?: Date;
}

/** audit_logs is written only by DB triggers (X-08); this module only reads it. */
@Injectable()
export class AuditService {
  constructor(private readonly prisma: PrismaService) {}

  async page(scope: Prisma.AuditLogWhereInput, q: AuditQuery) {
    const where: Prisma.AuditLogWhereInput = {
      ...scope,
      tableName: q.table,
      actorUserId: q.actor,
      actorType: q.actorType,
      appAction: q.action,
      ...((q.from || q.to) && { occurredAt: { gte: q.from, lte: q.to } }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.db.auditLog.findMany({ where, orderBy: { id: 'desc' }, ...skipTake(q) }),
      this.prisma.db.auditLog.count({ where }),
    ]);
    const names = new Map((await this.prisma.db.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.actorUserId).filter((x): x is string => !!x))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    return pageOf(
      rows.map((r) => ({
        id: String(r.id), occurredAt: r.occurredAt, table: r.tableName, rowId: r.rowId, operation: r.operation, action: r.appAction, courseId: r.courseId, targetUserId: r.targetUserId,
        changedColumns: r.changedColumns, oldValues: r.oldValues, newValues: r.newValues, actorType: r.actorType, actorUserId: r.actorUserId, actorName: r.actorUserId ? (names.get(r.actorUserId) ?? null) : null,
        actorRole: r.actorRole, reason: r.reason, source: r.source, requestId: r.requestId, ip: r.ip, dbUser: r.actorType === 'DB_DIRECT' ? r.dbUser : undefined,
      })),
      total,
      q,
    );
  }
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller()
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** CA-04 change history of a course (course admin). */
  @Perm('studio.history.view') @CourseRole('COURSE_ADMIN') @Get('courses/:courseId/history')
  course(@Param('courseId', IdPipe) courseId: string, @Query() q: AuditQuery) {
    return this.audit.page({ courseId }, q);
  }

  /** A-02 per-user history. */
  @Perm('admin.users.view') @Roles('PLATFORM_ADMIN') @Get('admin/users/:id/history')
  user(@Param('id', IdPipe) id: string, @Query() q: AuditQuery) {
    return this.audit.page({ targetUserId: id }, q);
  }

  /** W3-23 whole log; DB_DIRECT rows are console edits outside the app. */
  @Perm('admin.audit.view') @Roles('PLATFORM_ADMIN') @Get('admin/audit')
  all(@Query() q: AuditQuery) {
    return this.audit.page({}, q);
  }
}

@Module({ controllers: [AuditController], providers: [AuditService], exports: [AuditService] })
export class AuditModule {}
