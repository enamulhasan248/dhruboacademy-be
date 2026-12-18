import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Perm, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { ContentService } from '../content/content.service';
import { CoursesService } from '../courses/courses.service';
import { LearningService } from '../learning/learning.service';
import { AdminCourseQuery, AdminReasonDto, DeletedQuery, EnrollmentQuery, GrantDto, ReassignAdminDto } from './admin.dto';

/** A-03, A-04, T-07 restore (platform admin only; others get 404). Unpublish any course: POST /courses/:id/unpublish. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminCoursesController {
  constructor(
    private readonly courses: CoursesService,
    private readonly content: ContentService,
    private readonly learning: LearningService,
    private readonly prisma: PrismaService,
  ) {}

  @Perm('admin.courses.view') @Get('courses')
  list(@Query() q: AdminCourseQuery) {
    return this.courses.adminList(q);
  }

  @Perm('admin.courses.view') @Get('courses/:id')
  detail(@Param('id', IdPipe) id: string) {
    return this.courses.adminDetail(id);
  }

  @Perm('admin.courses.changeAdmin') @Put('courses/:id/admin')
  reassign(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: ReassignAdminDto) {
    return this.courses.reassignAdmin(ctx, id, dto.userId, dto.reason);
  }

  /** W3-07: delete batches across courses (or one course). */
  @Perm('admin.deleted.view') @Get('deleted')
  async deleted(@Query() q: DeletedQuery) {
    const ids = q.courseId ? [q.courseId] : (await this.prisma.db.contentNode.findMany({ where: { deletedAt: { not: null } }, distinct: ['courseId'], select: { courseId: true } })).map((r) => r.courseId);
    const out = [];
    for (const courseId of ids) out.push(...(await this.content.deleted(courseId)).map((b) => ({ ...b, courseId })));
    return out.sort((a, b) => +new Date(b.deletedAt!) - +new Date(a.deletedAt!));
  }

  @Perm('admin.deleted.restore') @HttpCode(200) @Post('nodes/:id/restore')
  restore(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: AdminReasonDto) {
    return this.content.restore(ctx, id, dto.reason);
  }

  /** Brief Q13: turn down a restore request (restoring the batch closes it automatically). */
  @Perm('admin.deleted.decline') @HttpCode(200) @Post('restore-requests/:id/decline')
  declineRestore(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: AdminReasonDto) {
    return this.content.declineRestore(ctx, id, dto.reason);
  }

  @Perm('admin.enrollments.view') @Get('enrollments')
  enrollments(@Query() q: EnrollmentQuery) {
    return this.learning.adminList(q);
  }

  @Perm('admin.enrollments.grant') @Post('enrollments')
  grant(@Ctx() ctx: RequestCtx, @Body() dto: GrantDto) {
    return this.learning.grant(ctx, dto.userId, dto.courseId, dto.reason);
  }

  @Perm('admin.enrollments.revoke') @HttpCode(200) @Post('enrollments/:id/revoke')
  revoke(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: AdminReasonDto) {
    return this.learning.revoke(ctx, id, dto.reason);
  }
}
