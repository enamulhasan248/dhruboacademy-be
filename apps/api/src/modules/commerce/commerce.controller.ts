import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Idempotent } from '../../common/idempotency';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { BkashPaymentDto } from '../payments/payment-methods.dto';
import { PaymentsService } from '../payments/payments.service';
import { CouponCheckDto, CreateOrderDto, OrderListQuery } from './commerce.dto';
import { CommerceService } from './commerce.service';

/** Checkout (S-02, S-07). Every route is the caller's own data. Students only (D-055). */
@ApiTags('checkout')
@ApiBearerAuth()
@Roles('STUDENT')
@Controller()
export class CommerceController {
  constructor(
    private readonly commerce: CommerceService,
    private readonly payments: PaymentsService,
  ) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } }) @HttpCode(200) @Post('coupons/check')
  async check(@Ctx() ctx: RequestCtx, @Body() dto: CouponCheckDto) {
    const { course: _c, ...quote } = await this.commerce.quote(ctx.userId!, dto.courseId, dto.code);
    return quote;
  }

  @Idempotent() @Post('orders')
  create(@Ctx() ctx: RequestCtx, @Body() dto: CreateOrderDto) {
    return this.commerce.createOrder(ctx, dto);
  }

  @Idempotent() @HttpCode(200) @Post('orders/:id/pay')
  pay(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.payments.pay(ctx, id);
  }

  /** Manual bKash (D-059): the number and transaction id of a transfer the student already made. */
  @Idempotent() @HttpCode(200) @Post('orders/:id/bkash')
  async bkash(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: BkashPaymentDto) {
    await this.payments.submitBkash(ctx, id, dto);
    return this.commerce.orderView(id, ctx.userId!);
  }

  /** Result page polls this (W1-20); the browser never reports the outcome itself (X-02). */
  @Get('orders/:id')
  order(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.commerce.orderView(id, ctx.userId!);
  }

  @Get('me/orders')
  mine(@Ctx() ctx: RequestCtx, @Query() q: OrderListQuery) {
    return this.commerce.myOrders(ctx.userId!, q);
  }
}
