import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { PermissionKey } from '@shikhi/shared';
import type { Request } from 'express';
import { CourseRole, Perm, PermAny, PermFrom, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { AddTeacherDto, CouponDto, CreateCourseDto, DeleteCourseDto, ReasonOptionalDto, TeacherSearchQuery, UpdateCouponDto, UpdateCourseDto } from './courses.dto';
import { CoursesService } from './courses.service';

/** Price and the other fields are separate permissions; a request that changes both needs both. */
const updateKeys = (req: Request): PermissionKey[] => {
  const fields = Object.keys(req.body ?? {}).filter((k) => k !== 'lockVersion');
  const others = fields.filter((k) => k !== 'price');
  return [...(fields.includes('price') ? ['studio.pricing.setPrice' as const] : []), ...(others.length || !fields.length ? ['studio.courses.update' as const] : [])];
};

/** Studio side of courses (api-contract.md Studio — courses). Course-role misses answer 404. */
@ApiTags('studio')
@ApiBearerAuth()
@Controller()
export class StudioCoursesController {
  constructor(private readonly courses: CoursesService) {}

  @Perm('studio.courses.view') @Roles('TEACHER', 'PLATFORM_ADMIN') @Get('studio/courses')
  list(@Ctx() ctx: RequestCtx) {
    return this.courses.studioList(ctx);
  }

  @Perm('studio.courses.create') @Roles('TEACHER', 'PLATFORM_ADMIN') @Post('courses')
  create(@Ctx() ctx: RequestCtx, @Body() dto: CreateCourseDto) {
    return this.courses.create(ctx, dto);
  }

  @Perm('studio.courses.view') @CourseRole('TEACHER') @Get('studio/courses/:courseId')
  detail(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string) {
    return this.courses.studioDetail(ctx, id);
  }

  /** Admins reach this for the price only (D-057). */
  @PermFrom(updateKeys) @CourseRole('TEACHER') @Patch('courses/:courseId')
  update(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string, @Body() dto: UpdateCourseDto) {
    return this.courses.update(ctx, id, dto);
  }

  @Perm('studio.courses.publish') @CourseRole('COURSE_ADMIN') @HttpCode(200) @Post('courses/:courseId/publish')
  publish(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string) {
    return this.courses.setStatus(ctx, id, 'PUBLISHED');
  }

  /** CA-02; platform admins pass the course-role guard too (A-03). */
  @Perm('studio.courses.unpublish') @CourseRole('COURSE_ADMIN') @HttpCode(200) @Post('courses/:courseId/unpublish')
  unpublish(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string, @Body() dto: ReasonOptionalDto) {
    return this.courses.setStatus(ctx, id, 'UNPUBLISHED', dto.reason);
  }

  @Perm('studio.courses.delete') @CourseRole('COURSE_ADMIN') @HttpCode(204) @Delete('courses/:courseId')
  async remove(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string, @Body() dto: DeleteCourseDto) {
    await this.courses.softDelete(ctx, id, dto.reason);
  }

  @Perm('studio.team.view') @CourseRole('TEACHER') @Get('courses/:courseId/teachers')
  teachers(@Param('courseId', IdPipe) id: string) {
    return this.courses.teachers(id);
  }

  @Perm('studio.team.add') @CourseRole('COURSE_ADMIN') @Post('courses/:courseId/teachers')
  addTeacher(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string, @Body() dto: AddTeacherDto) {
    return this.courses.addTeacher(ctx, id, dto.userId);
  }

  @Perm('studio.team.remove') @CourseRole('COURSE_ADMIN') @Delete('courses/:courseId/teachers/:userId')
  removeTeacher(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string, @Param('userId', IdPipe) userId: string) {
    return this.courses.removeTeacher(ctx, id, userId);
  }

  /** Add-teacher and change-course-admin search: course admins and platform admins only, so the teacher list isn't public to every teacher. */
  @PermAny('studio.team.add', 'admin.courses.changeAdmin') @Roles('TEACHER', 'PLATFORM_ADMIN') @Get('studio/teachers')
  async searchTeachers(@Ctx() ctx: RequestCtx, @Query() q: TeacherSearchQuery) {
    return this.courses.searchTeachers(ctx, q.q);
  }

  @Perm('studio.pricing.view') @CourseRole('COURSE_ADMIN') @Get('courses/:courseId/coupons')
  coupons(@Param('courseId', IdPipe) id: string) {
    return this.courses.coupons(id);
  }

  @Perm('studio.pricing.create') @CourseRole('COURSE_ADMIN') @Post('courses/:courseId/coupons')
  createCoupon(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) id: string, @Body() dto: CouponDto) {
    return this.courses.createCoupon(ctx, id, dto);
  }

  @Perm('studio.pricing.update') @CourseRole('COURSE_ADMIN', 'id', 'coupon') @Patch('coupons/:id')
  updateCoupon(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: UpdateCouponDto) {
    return this.courses.updateCoupon(ctx, id, dto);
  }
}
