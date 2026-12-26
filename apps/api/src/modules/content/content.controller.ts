import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CourseRole, Perm } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { CreateNodeDto, DraftDto, PublishNodesDto, RestoreRequestDto, UpdateNodeDto } from './content.dto';
import { ContentService } from './content.service';

/** Course tree, drafts, publish, delete (api-contract.md Studio — content). */
@ApiTags('studio')
@ApiBearerAuth()
@Controller()
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @Perm('studio.content.view') @CourseRole('TEACHER') @Get('courses/:courseId/nodes')
  tree(@Param('courseId', IdPipe) courseId: string) {
    return this.content.tree(courseId);
  }

  @Perm('studio.deleted.view') @CourseRole('TEACHER') @Get('courses/:courseId/deleted')
  deleted(@Param('courseId', IdPipe) courseId: string) {
    return this.content.deleted(courseId);
  }

  /** The course comes from the body (`courseId`). */
  @Perm('studio.content.create') @CourseRole('TEACHER') @Post('nodes')
  create(@Ctx() ctx: RequestCtx, @Body() dto: CreateNodeDto) {
    return this.content.create(ctx, dto);
  }

  @Perm('studio.content.update') @CourseRole('TEACHER', 'id', 'node') @Patch('nodes/:id')
  update(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: UpdateNodeDto) {
    return this.content.update(ctx, id, dto);
  }

  @Perm('studio.content.view') @CourseRole('TEACHER', 'id', 'node') @Get('nodes/:id/revisions')
  revisions(@Param('id', IdPipe) id: string) {
    return this.content.revisions(id);
  }

  @Perm('studio.content.update') @CourseRole('TEACHER', 'id', 'node') @HttpCode(200) @Post('nodes/:id/draft')
  saveDraft(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: DraftDto) {
    return this.content.saveDraft(ctx, id, dto);
  }

  @Perm('studio.content.publish') @CourseRole('TEACHER', 'id', 'node') @HttpCode(200) @Post('nodes/:id/publish')
  publish(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.content.publish(ctx, id);
  }

  /** Bulk publish: what can go live does, the rest comes back in `skipped`. */
  @Perm('studio.content.publish') @CourseRole('TEACHER') @HttpCode(200) @Post('courses/:courseId/nodes/publish')
  publishMany(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) courseId: string, @Body() dto: PublishNodesDto) {
    return this.content.publishMany(ctx, courseId, dto.nodeIds);
  }

  @Perm('studio.content.unpublish') @CourseRole('TEACHER', 'id', 'node') @HttpCode(200) @Post('nodes/:id/unpublish')
  unpublish(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.content.unpublish(ctx, id);
  }

  /** W2-13 (Brief Q13): ask the platform admin to restore a deleted batch. */
  @Perm('studio.deleted.request') @CourseRole('TEACHER', 'id', 'node') @Post('nodes/:id/restore-request')
  requestRestore(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: RestoreRequestDto) {
    return this.content.requestRestore(ctx, id, dto.reason);
  }

  @Perm('studio.content.delete') @CourseRole('TEACHER', 'id', 'node') @Delete('nodes/:id')
  remove(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.content.softDelete(ctx, id);
  }
}
