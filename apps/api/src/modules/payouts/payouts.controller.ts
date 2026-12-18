import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Perm, Roles } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Idempotent } from '../../common/idempotency';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { AdjustmentDto, CancelPayoutDto, LedgerQuery, PayoutDto, SetShareDto, ShareQuery } from './payouts.dto';
import { PayoutsService } from './payouts.service';

/** A-08 (platform admin). */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@Controller('admin')
export class AdminPayoutsController {
  constructor(private readonly payouts: PayoutsService) {}

  @Perm('admin.shares.view') @Get('revenue-shares')
  shares(@Query() q: ShareQuery) {
    return this.payouts.shares(q.courseId);
  }

  @Perm('admin.shares.create') @Post('revenue-shares')
  setShare(@Ctx() ctx: RequestCtx, @Body() dto: SetShareDto) {
    return this.payouts.setShare(ctx, dto);
  }

  @Perm('admin.payouts.view') @Get('payouts')
  balances() {
    return this.payouts.balances();
  }

  @Perm('admin.payouts.view') @Get('payouts/teachers/:id')
  teacher(@Param('id', IdPipe) id: string) {
    return this.payouts.teacher(id);
  }

  @Perm('admin.payouts.record') @Idempotent() @Post('payouts')
  record(@Ctx() ctx: RequestCtx, @Body() dto: PayoutDto) {
    return this.payouts.recordPayout(ctx, dto);
  }

  @Perm('admin.payouts.cancel') @HttpCode(200) @Post('payouts/:id/cancel')
  cancel(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: CancelPayoutDto) {
    return this.payouts.cancelPayout(ctx, id, dto.reason);
  }

  @Perm('admin.payouts.adjust') @Post('earnings/adjustments')
  adjust(@Ctx() ctx: RequestCtx, @Body() dto: AdjustmentDto) {
    return this.payouts.adjust(ctx, dto);
  }

  @Perm('admin.ledger.view') @Get('ledger')
  ledger(@Query() q: LedgerQuery) {
    return this.payouts.ledger(q.page, q.pageSize);
  }
}

/** W2-19: a teacher's own earnings. */
@ApiTags('studio')
@ApiBearerAuth()
@Controller('studio')
export class StudioEarningsController {
  constructor(private readonly payouts: PayoutsService) {}

  @Perm('studio.earnings.view') @Roles('TEACHER', 'PLATFORM_ADMIN') @Get('earnings')
  mine(@Ctx() ctx: RequestCtx) {
    return this.payouts.myEarnings(ctx);
  }
}
