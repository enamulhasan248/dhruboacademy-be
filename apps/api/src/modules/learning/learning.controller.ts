import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CourseRole, Perm, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { PageQuery } from '../../common/pagination';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { ProgressDto } from './learning.dto';
import { LearningService } from './learning.service';

/** S-03, S-06 (api-contract.md Learning). Ownership: always the caller's own rows. Students only (D-055). */
@ApiTags('learning')
@ApiBearerAuth()
@Roles('STUDENT')
@Controller('me')
export class LearningController {
  constructor(private readonly learning: LearningService) {}

  @Get('courses')
  myCourses(@Ctx() ctx: RequestCtx) {
    return this.learning.myCourses(ctx);
  }

  @Get('courses/:courseId/progress')
  progress(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) courseId: string) {
    return this.learning.courseProgress(ctx, courseId);
  }

  @Get('courses/:courseId/certificate')
  certificate(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) courseId: string) {
    return this.learning.certificate(ctx, courseId);
  }

  @Throttle({ default: { limit: 120, ttl: 60_000 } }) @Put('progress/:nodeId')
  save(@Ctx() ctx: RequestCtx, @Param('nodeId', IdPipe) nodeId: string, @Body() dto: ProgressDto) {
    return this.learning.saveProgress(ctx, nodeId, dto);
  }
}

/** T-09: course teachers see enrollments and completion for their course. */
@ApiTags('studio')
@ApiBearerAuth()
@Controller('courses')
export class CourseStudentsController {
  constructor(private readonly learning: LearningService) {}

  @Perm('studio.students.view') @CourseRole('TEACHER') @Get(':courseId/enrollments')
  students(@Param('courseId', IdPipe) courseId: string, @Query() q: PageQuery) {
    return this.learning.courseStudents(courseId, q);
  }
}
