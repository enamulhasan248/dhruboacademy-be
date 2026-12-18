import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsUUID, ValidateIf } from 'class-validator';
import { Perm, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { PageQuery } from '../../common/pagination';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { OrderListQuery } from '../commerce/commerce.dto';
import { CommerceService } from '../commerce/commerce.service';
import { CouponDto, UpdateCouponDto } from '../courses/courses.dto';
import { CoursesService } from '../courses/courses.service';
import { PaymentsService } from '../payments/payments.service';
import { NoteDto } from './admin.dto';

class AdminOrderQuery extends OrderListQuery {
  @IsOptional() q?: string;
  @IsOptional() @IsUUID() courseId?: string;
}
class PaymentTabQuery extends PageQuery {
  @IsOptional() @IsIn(['review', 'duplicates', 'stuck', 'failed']) tab: 'review' | 'duplicates' | 'stuck' | 'failed' = 'review';
}
class CouponListQuery extends PageQuery {
  /** A course id, or `platform` for platform-wide coupons. */
  @IsOptional() courseId?: string;
}
class AdminCouponDto extends CouponDto {
  /** Omit for a platform-wide coupon. */
  @IsOptional() @ValidateIf((o) => o.courseId !== null) @IsUUID() courseId?: string | null;
}

/** A-05 orders + payment review, A-06 coupons (refunds: /admin/refunds). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminMoneyController {
  constructor(
    private readonly commerce: CommerceService,
    private readonly payments: PaymentsService,
    private readonly courses: CoursesService,
  ) {}

  @Perm('admin.orders.view') @Get('orders')
  orders(@Query() q: AdminOrderQuery) {
    return this.commerce.adminOrders(q);
  }

  @Perm('admin.orders.view') @Get('orders/:id')
  order(@Param('id', IdPipe) id: string) {
    return this.commerce.adminOrder(id);
  }

  @Perm('admin.payments.view') @Get('payments')
  paymentsQueue(@Query() q: PaymentTabQuery) {
    return this.payments.adminPayments(q.tab, q.page, q.pageSize);
  }

  @Perm('admin.payments.release') @HttpCode(200) @Post('payments/:id/release')
  release(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: NoteDto) {
    return this.payments.review(ctx, id, 'release', dto.note);
  }

  @Perm('admin.payments.refuse') @HttpCode(200) @Post('payments/:id/refuse')
  refuse(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: NoteDto) {
    return this.payments.review(ctx, id, 'refuse', dto.note);
  }

  @Perm('admin.coupons.view') @Get('coupons')
  coupons(@Query() q: CouponListQuery) {
    return this.courses.allCoupons(q);
  }

  @Perm('admin.coupons.create') @Post('coupons')
  createCoupon(@Ctx() ctx: RequestCtx, @Body() dto: AdminCouponDto) {
    const { courseId, ...coupon } = dto;
    return this.courses.createAnyCoupon(ctx, courseId ?? null, coupon);
  }

  @Perm('admin.coupons.update') @Patch('coupons/:id')
  updateCoupon(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: UpdateCouponDto) {
    return this.courses.updateCoupon(ctx, id, dto);
  }
}
