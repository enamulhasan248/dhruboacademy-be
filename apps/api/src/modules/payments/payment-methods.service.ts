import { Inject, Injectable } from '@nestjs/common';
import { Prisma, withAudit } from '@shikhi/db';
import { AppError } from '../../common/errors';
import type { RequestCtx } from '../../common/request-context';
import { ENV, type Env } from '../../config/env';
import { PrismaService } from '../../infra/prisma.service';
import { PAYMENT_GATEWAY, type PaymentGateway } from '../../ports/payment-gateway';
import { imageRule } from '../site/site-content';

export interface BkashSettings {
  enabled: boolean;
  number: string;
  /** PERSONAL = the student uses "Send Money"; MERCHANT = "Payment". */
  accountType: 'PERSONAL' | 'MERCHANT';
  qrUrl: string | null;
  instructions: string | null;
}
interface Stored {
  bkash: BkashSettings;
  sslcommerz: boolean;
}

export const PAYMENT_METHODS_KEY = 'payment_methods';
const NONE: Stored = { bkash: { enabled: false, number: '', accountType: 'PERSONAL', qrUrl: null, instructions: null }, sslcommerz: false };

/** How students may pay (D-059): one platform_settings row, edited by the Super Admin only. No row = everything off. */
@Injectable()
export class PaymentMethodsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private async stored(): Promise<Stored> {
    const row = await this.prisma.db.platformSetting.findUnique({ where: { key: PAYMENT_METHODS_KEY }, select: { value: true } });
    const v = (row?.value ?? {}) as Partial<Stored>;
    return { bkash: { ...NONE.bkash, ...v.bkash }, sslcommerz: v.sslcommerz === true };
  }

  /** Checkout: only what is switched on. */
  async forCheckout() {
    const { bkash, sslcommerz } = await this.stored();
    const { enabled, ...account } = bkash;
    return { bkash: enabled ? account : null, sslcommerz };
  }

  /** SSLCommerz can be switched on here once its real gateway replaces the stub (D-038). */
  async forAdmin() {
    const { bkash, sslcommerz } = await this.stored();
    return { bkash, sslcommerz: { enabled: sslcommerz, connected: this.gateway.name !== 'stub' } };
  }

  async setBkash(ctx: RequestCtx, bkash: BkashSettings) {
    if (bkash.enabled && !bkash.number) throw new AppError('VALIDATION_FAILED', { fields: { number: 'REQUIRED' } });
    if (bkash.qrUrl && !imageRule(this.env.API_PUBLIC_URL)(bkash.qrUrl)) throw new AppError('VALIDATION_FAILED', { fields: { qrUrl: 'IMAGE' } });
    const value = { ...(await this.stored()), bkash } as unknown as Prisma.InputJsonValue;
    await withAudit(
      this.prisma.db,
      ctx,
      (tx) =>
        tx.platformSetting.upsert({
          where: { key: PAYMENT_METHODS_KEY },
          create: { key: PAYMENT_METHODS_KEY, value, description: 'How students may pay (Payment methods page)', updatedById: ctx.userId },
          update: { value, updatedById: ctx.userId },
        }),
      { action: 'PAYMENT_METHODS_SAVED' },
    );
    return this.forAdmin();
  }

  async require(method: 'BKASH' | 'SSLCOMMERZ') {
    const s = await this.stored();
    if (!(method === 'BKASH' ? s.bkash.enabled : s.sslcommerz)) throw new AppError('PAYMENT_METHOD_UNAVAILABLE');
  }
}
