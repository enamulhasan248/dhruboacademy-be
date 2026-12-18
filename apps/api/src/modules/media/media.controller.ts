import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req, Res, type RawBodyRequest } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { CourseRole, Perm, Public } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { CreateUploadDto, MediaUrlQuery } from './media.dto';
import { AppError } from '../../common/errors';
import { AvatarUploadDto } from '../users/users.dto';
import { UsersService } from '../users/users.service';
import { MediaService } from './media.service';

/** T-04 uploads (api-contract.md Studio — media). */
@ApiTags('media')
@Controller()
export class MediaController {
  constructor(
    private readonly media: MediaService,
    private readonly users: UsersService,
  ) {}

  /** W2-20 / W1-15 profile photo: presigned upload of the caller's own image (no course). */
  @ApiBearerAuth() @Post('me/avatar')
  avatarUpload(@Ctx() ctx: RequestCtx, @Body() dto: AvatarUploadDto) {
    return this.media.createUpload(ctx, { ...dto, courseId: null, kind: 'IMAGE' });
  }

  /** Checks the stored file, then makes it the caller's public photo. */
  @ApiBearerAuth() @HttpCode(200) @Post('me/avatar/:id/complete')
  async avatarComplete(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    const a = await this.media.require(id);
    if (a.courseId || a.createdById !== ctx.userId) throw new AppError('NOT_FOUND');
    await this.media.complete(ctx, id);
    return this.users.setAvatar(ctx, id);
  }

  @Perm('studio.media.upload') @ApiBearerAuth() @CourseRole('TEACHER') @Post('media/uploads')
  createUpload(@Ctx() ctx: RequestCtx, @Body() dto: CreateUploadDto) {
    return this.media.createUpload(ctx, dto);
  }

  @Perm('studio.media.upload') @ApiBearerAuth() @CourseRole('TEACHER', 'id', 'media') @HttpCode(200) @Post('media/uploads/:id/complete')
  complete(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.media.complete(ctx, id);
  }

  @Perm('studio.media.view') @ApiBearerAuth() @CourseRole('TEACHER') @Get('courses/:courseId/media')
  list(@Param('courseId', IdPipe) courseId: string) {
    return this.media.list(courseId);
  }

  @Perm('studio.media.delete') @ApiBearerAuth() @CourseRole('TEACHER', 'id', 'media') @HttpCode(204) @Delete('media/:id')
  async remove(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    await this.media.remove(ctx, id);
  }

  /** X-03: per-view signed URL (5 min file / 2 h video token). Never cached. */
  @Public() @Throttle({ default: { limit: 120, ttl: 60_000 } }) @Get('media/:id/url')
  async url(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Query() q: MediaUrlQuery, @Res({ passthrough: true }) res: Response) {
    res.setHeader('cache-control', 'no-store');
    return this.media.signedUrl(ctx, id, q.nodeId);
  }

  /** Stable URL for course thumbnails / teacher avatars on cached public pages. */
  @Public() @SkipThrottle() @Get('media/:id/public')
  async publicImage(@Param('id', IdPipe) id: string, @Res() res: Response) {
    res.setHeader('cache-control', 'public, max-age=240');
    res.redirect(302, await this.media.publicImage(id));
  }

  /** Video host → us; signature checked on the raw body. Unknown provider or bad signature = 404. */
  @Public() @SkipThrottle() @HttpCode(204) @Post('media/webhooks/:provider')
  async webhook(@Param('provider') provider: string, @Req() req: RawBodyRequest<Request>, @Body() body: unknown) {
    await this.media.webhook(provider, req.headers, req.rawBody, body);
  }
}
