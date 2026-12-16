import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../../common/auth/decorators';
import { AppError } from '../../common/errors';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { StubPaymentGateway } from '../../ports/payment-gateway';
import { PaymentsService, type GatewayMessage } from './payments.service';

/**
 * SSLCommerz → us (X-01). The IPN is server-to-server; success / fail / cancel are the student's browser posting
 * the gateway's form, so they only ever trigger the same validated handler and then redirect to the result page.
 * IP allowlist for the IPN: with the real adapter (D-038).
 */
@ApiExcludeController()
@Public()
@SkipThrottle()
@Controller('payments')
export class GatewayController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly prisma: PrismaService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @HttpCode(200) @Post('sslcommerz/ipn')
  async ipn(@Req() req: Request, @Body() body: Record<string, string>) {
    await this.payments.handle('IPN', body ?? {}, req.ip ?? null);
    return 'OK';
  }

  @Post('sslcommerz/success') success(@Req() q: Request, @Body() b: Record<string, string>, @Res() r: Response) { return this.redirect('SUCCESS_REDIRECT', q, b, r); }
  @Post('sslcommerz/fail') fail(@Req() q: Request, @Body() b: Record<string, string>, @Res() r: Response) { return this.redirect('FAIL_REDIRECT', q, b, r); }
  @Post('sslcommerz/cancel') cancel(@Req() q: Request, @Body() b: Record<string, string>, @Res() r: Response) { return this.redirect('CANCEL_REDIRECT', q, b, r); }

  private async redirect(kind: GatewayMessage, req: Request, body: Record<string, string>, res: Response) {
    let orderId: string | null = null;
    try {
      orderId = (await this.payments.handle(kind, body ?? {}, req.ip ?? null)).orderId;
    } catch {
      // The result page polls the server; reconciliation settles whatever failed here.
    }
    // A cross-site POST from the gateway carries no locale cookie: use the buyer's language.
    const owner = orderId ? await this.prisma.db.order.findUnique({ where: { id: orderId }, select: { user: { select: { preferredLocale: true } } } }) : null;
    const locale = owner?.user.preferredLocale ?? req.locale;
    const qs = orderId ? `?order=${orderId}` : '';
    res.redirect(303, `${this.env.WEB_ORIGIN}/${locale}/checkout/result${qs}`);
  }

  /**
   * Local stand-in for the gateway's hosted page (PAYMENT_GATEWAY=stub only): three buttons post the
   * same form fields SSLCommerz would, so the whole browser flow runs without credentials.
   */
  @Get('stub/checkout')
  async stubCheckout(@Query('tran_id') tranId: string, @Res() res: Response) {
    if (this.env.PAYMENT_GATEWAY !== 'stub' || this.env.NODE_ENV === 'production') throw new AppError('NOT_FOUND');
    const p = tranId ? await this.prisma.db.payment.findUnique({ where: { tranId } }) : null;
    if (!p) throw new AppError('NOT_FOUND');
    const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
    const form = (path: string, status: string, label: string) =>
      `<form method="post" action="/api/v1/payments/sslcommerz/${path}"><input type="hidden" name="tran_id" value="${esc(p.tranId)}"><input type="hidden" name="val_id" value="${StubPaymentGateway.valId({ tranId: p.tranId, amount: p.amount.toFixed(2) })}"><input type="hidden" name="amount" value="${p.amount.toFixed(2)}"><input type="hidden" name="currency" value="BDT"><input type="hidden" name="status" value="${status}"><button>${label}</button></form>`;
    res.type('html').send(`<!doctype html><meta charset="utf-8"><title>Stub gateway</title><h1>Stub payment: BDT ${p.amount.toFixed(2)}</h1>${form('success', 'VALID', 'Pay')}${form('fail', 'FAILED', 'Fail')}${form('cancel', 'CANCELLED', 'Cancel')}`);
  }
}
