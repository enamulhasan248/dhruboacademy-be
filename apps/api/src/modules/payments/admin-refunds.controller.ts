import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Perm, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Idempotent } from '../../common/idempotency';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { CompleteRefundDto, CreateRefundDto, RefundListQuery } from '../commerce/commerce.dto';
import { PaymentsService } from './payments.service';

/** A-06 refunds (platform admin). The DB enforces the paid limit, the 7-day window and the reference. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin/refunds')
export class AdminRefundsController {
  constructor(private readonly payments: PaymentsService) {}

  @Perm('admin.refunds.view')
  @Get()
  list(@Query() q: RefundListQuery) {
    return this.payments.listRefunds(q);
  }

  @Perm('admin.refunds.create') @Idempotent() @Post()
  create(@Ctx() ctx: RequestCtx, @Body() dto: CreateRefundDto) {
    return this.payments.requestRefund(ctx, dto);
  }

  @Perm('admin.refunds.complete') @Idempotent() @HttpCode(200) @Post(':id/complete')
  complete(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: CompleteRefundDto) {
    return this.payments.completeManual(ctx, id, dto.externalReference);
  }

  @Perm('admin.refunds.cancel') @Idempotent() @HttpCode(200) @Post(':id/cancel')
  cancel(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.payments.cancel(ctx, id);
  }
}
