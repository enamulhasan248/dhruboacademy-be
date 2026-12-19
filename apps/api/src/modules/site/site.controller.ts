import type { PermissionKey } from '@shikhi/shared';
import type { Request } from 'express';
import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { withAudit } from '@shikhi/db';
import { PermAny, PermFrom, Public, Roles } from '../../common/auth/decorators';
import { AppError } from '../../common/errors';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { PrismaService } from '../../infra/prisma.service';
import { MediaService } from '../media/media.service';
import { SITE_IMAGE_MAX_BYTES, SiteDraftDto, SiteImageUploadDto, SitePublishDto } from './site.dto';
import { SiteService } from './site.service';

/**
 * 'home' is the carousel (W3-31: view, publish); 'homepage' the home page builder (W3-36); About and Contact are
 * Site pages. The last two have view, update (drafts) and publish.
 */
const sitePerm =
  (action: 'view' | 'update' | 'publish') =>
  (req: Request): PermissionKey[] =>
    req.params.page === 'home'
      ? [action === 'view' ? 'admin.carousel.view' : 'admin.carousel.publish']
      : [req.params.page === 'homepage' ? `admin.homePage.${action}` : `admin.sitePages.${action}`];

/** Live About / Contact / carousel / home page content for the public pages (404 until first publish). */
@ApiTags('site')
@Controller('site-pages')
export class SiteController {
  constructor(private readonly site: SiteService) {}

  @Public() @Get(':page')
  live(@Param('page') page: string) {
    return this.site.live(this.site.page(page));
  }
}

/** W3-28…30 Site pages editor (platform admin only; others get 404). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin/site-pages')
export class AdminSiteController {
  constructor(
    private readonly site: SiteService,
    private readonly media: MediaService,
    private readonly prisma: PrismaService,
  ) {}

  @PermAny('admin.sitePages.view', 'admin.carousel.view', 'admin.homePage.view')
  @Get()
  list() {
    return this.site.list();
  }

  /** Image slot upload: the caller's own image, presigned (≤ 2 MB, JPG / PNG / WebP). */
  @PermAny('admin.sitePages.update', 'admin.carousel.publish', 'admin.homePage.update')
  @Post('images')
  imageUpload(@Ctx() ctx: RequestCtx, @Body() dto: SiteImageUploadDto) {
    return this.media.createUpload(ctx, { ...dto, courseId: null, kind: 'IMAGE' });
  }

  /** Checks the stored file, makes it public and returns the link to put in the content. */
  @PermAny('admin.sitePages.update', 'admin.carousel.publish', 'admin.homePage.update') @HttpCode(200) @Post('images/:id/complete')
  async imageComplete(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    const a = await this.media.require(id);
    if (a.courseId || a.createdById !== ctx.userId || a.kind !== 'IMAGE') throw new AppError('NOT_FOUND');
    const done = await this.media.complete(ctx, id);
    // The presigned form allows the general image limit; site images keep the editor's 2 MB.
    if ((done.sizeBytes ?? 0) > SITE_IMAGE_MAX_BYTES) throw new AppError('VALIDATION_FAILED', { fields: { file: 'FILE_TOO_LARGE' }, maxBytes: SITE_IMAGE_MAX_BYTES });
    await withAudit(this.prisma.db, ctx, (tx) => tx.mediaAsset.update({ where: { id }, data: { visibility: 'PUBLIC' } }), { action: 'SITE_IMAGE_UPLOADED' });
    return { url: this.site.imageUrl(id) };
  }

  @PermFrom(sitePerm('view'))
  @Get(':page')
  get(@Param('page') page: string) {
    return this.site.get(this.site.page(page));
  }

  @PermFrom(sitePerm('update')) @Put(':page/draft')
  saveDraft(@Ctx() ctx: RequestCtx, @Param('page') page: string, @Body() dto: SiteDraftDto) {
    return this.site.saveDraft(ctx, this.site.page(page), dto.content);
  }

  @PermFrom(sitePerm('update')) @HttpCode(204) @Delete(':page/draft')
  async discardDraft(@Ctx() ctx: RequestCtx, @Param('page') page: string) {
    await this.site.discardDraft(ctx, this.site.page(page));
  }

  @PermFrom(sitePerm('publish')) @HttpCode(200) @Post(':page/publish')
  publish(@Ctx() ctx: RequestCtx, @Param('page') page: string, @Body() dto: SitePublishDto) {
    return this.site.publish(ctx, this.site.page(page), dto);
  }
}
