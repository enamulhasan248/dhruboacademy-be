import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Perm, Public, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { AdminReasonDto } from '../admin/admin.dto';
import { AdminReviewQuery, ContactDto, ContactListQuery, ReviewDto, ReviewListQuery } from './community.dto';
import { CommunityService } from './community.service';

/** Brief NEW items (D-015): reviews (Q3), contact form (Q12). */
@ApiTags('community')
@Controller()
export class CommunityController {
  constructor(private readonly community: CommunityService) {}

  @Public() @Get('reviews')
  reviews(@Query() q: ReviewListQuery) {
    return this.community.publicList(q);
  }

  @ApiBearerAuth() @Roles('STUDENT') @Get('me/reviews/:courseId')
  mine(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) courseId: string) {
    return this.community.mine(ctx, courseId);
  }

  @ApiBearerAuth() @Roles('STUDENT') @Throttle({ default: { limit: 20, ttl: 60_000 } }) @Put('me/reviews/:courseId')
  save(@Ctx() ctx: RequestCtx, @Param('courseId', IdPipe) courseId: string, @Body() dto: ReviewDto) {
    return this.community.create(ctx, courseId, dto);
  }

  @Public() @Throttle({ default: { limit: 5, ttl: 60_000 } }) @HttpCode(204) @Post('contact')
  async contact(@Ctx() ctx: RequestCtx, @Body() dto: ContactDto) {
    await this.community.contact(ctx, dto);
  }
}

/** Moderation and the contact inbox (platform admin only; others get 404). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminCommunityController {
  constructor(private readonly community: CommunityService) {}

  @Perm('admin.reviews.view')
  @Get('reviews')
  reviews(@Query() q: AdminReviewQuery) {
    return this.community.adminList(q);
  }

  @Perm('admin.reviews.hide') @HttpCode(200) @Post('reviews/:id/hide')
  hide(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: AdminReasonDto) {
    return this.community.setVisibility(ctx, id, true, dto.reason);
  }

  @Perm('admin.reviews.show') @HttpCode(200) @Post('reviews/:id/show')
  show(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.community.setVisibility(ctx, id, false);
  }

  @Perm('admin.contact.view') @Get('contact-messages')
  messages(@Query() q: ContactListQuery) {
    return this.community.contactList(q);
  }

  @Perm('admin.contact.handle') @HttpCode(200) @Post('contact-messages/:id/handle')
  handle(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.community.handleContact(ctx, id);
  }
}
