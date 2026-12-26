import { Body, Controller, Get, Put } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Roles, SuperAdmin } from '../../common/auth/decorators';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { BkashSettingsDto } from './payment-methods.dto';
import { PaymentMethodsService } from './payment-methods.service';

@ApiTags('checkout')
@ApiBearerAuth()
@Roles('STUDENT')
@Controller('payment-methods')
export class PaymentMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  list() {
    return this.methods.forCheckout();
  }
}

/** Payment methods page (D-059): Super Admin only; everyone else gets 404. */
@ApiTags('admin')
@ApiBearerAuth()
@Roles('PLATFORM_ADMIN')
@SuperAdmin()
@Controller('admin/payment-methods')
export class AdminPaymentMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  get() {
    return this.methods.forAdmin();
  }

  /** The QR code image is uploaded first through /admin/site-pages/images, which returns its link. */
  @Put('bkash')
  setBkash(@Ctx() ctx: RequestCtx, @Body() dto: BkashSettingsDto) {
    return this.methods.setBkash(ctx, { enabled: dto.enabled, number: dto.number, accountType: dto.accountType, qrUrl: dto.qrUrl || null, instructions: dto.instructions || null });
  }
}
