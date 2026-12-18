import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { CourseQueryDto, TeacherQueryDto } from './catalog.dto';
import { CatalogService } from './catalog.service';
import { ContentService } from './content.service';

/** Public catalog (V-01…V-03, #12, D-015 teachers). A valid token, if sent, lets owners see unpublished pages. */
@ApiTags('catalog')
@Public()
@Controller()
export class CatalogController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly content: ContentService,
  ) {}

  /** S-03, S-04, V-04: one lesson or quiz (live revision), access by fn_can_access_node; free previews for visitors. */
  @Get('nodes/:id')
  node(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.content.learnerView(ctx, id, (courseId) => this.catalog.outlineOf(courseId));
  }

  @Get('courses')
  list(@Query() q: CourseQueryDto) {
    return this.catalog.list(q);
  }

  @Throttle({ default: { limit: 60, ttl: 60_000 } }) @Get('search')
  search(@Ctx() ctx: RequestCtx, @Query() q: CourseQueryDto) {
    return this.catalog.list(q, ctx, true);
  }

  /** Popular hashtags on published courses (W1-02 chips, studio suggestions). */
  @Get('hashtags')
  hashtags() {
    return this.catalog.hashtags();
  }

  @Get('courses/:slug')
  detail(@Ctx() ctx: RequestCtx, @Param('slug') slug: string) {
    return this.catalog.detail(slug, ctx);
  }

  @Get('courses/:slug/outline')
  outline(@Ctx() ctx: RequestCtx, @Param('slug') slug: string) {
    return this.catalog.outline(slug, ctx);
  }

  @Get('teachers')
  teachers(@Query() q: TeacherQueryDto) {
    return this.catalog.teachers(q);
  }

  @Get('teachers/:id')
  teacher(@Param('id', IdPipe) id: string) {
    return this.catalog.teacher(id);
  }
}
