import { randomUUID } from 'node:crypto';
import type { Env } from '../config/env';

export const PAYMENT_GATEWAY = Symbol('PaymentGateway');

export interface GatewayValidation {
  status: 'VALID' | 'VALIDATED' | 'INVALID_TRANSACTION' | 'FAILED' | 'CANCELLED' | 'PENDING';
  tranId: string;
  valId: string | null;
  amount: string;
  currency: string;
  storeAmount: string | null;
  bankTranId: string | null;
  riskLevel: number | null;
  riskTitle: string | null;
  cardType: string | null;
  raw: Record<string, unknown>;
}

/**
 * SSLCommerz hosted checkout (Arch §6 Payments, §7.1). Real adapter later (D-038); every call is
 * stored in payment_gateway_events by the payments module, never by the adapter.
 */
export interface PaymentGateway {
  readonly name: string;
  initSession(o: {
    tranId: string;
    amount: string;
    currency: 'BDT';
    productName: string;
    customer: { name: string; email: string };
    urls: { success: string; fail: string; cancel: string; ipn: string };
  }): Promise<{ gatewayUrl: string; sessionKey: string; raw: Record<string, unknown> }>;
  validate(valId: string): Promise<GatewayValidation>;
  queryTransaction(tranId: string): Promise<GatewayValidation[]>;
  /** IPN / redirect payload signature (`verify_sign` / `verify_key`). */
  verifySignature(payload: Record<string, string>): boolean;
  refund(o: { bankTranId: string; amount: string; refundRef: string; remarks: string }): Promise<{ gatewayRefundRef: string | null; status: 'PROCESSING' | 'COMPLETED' | 'FAILED'; raw: Record<string, unknown> }>;
  refundStatus(gatewayRefundRef: string): Promise<{ status: 'PROCESSING' | 'COMPLETED' | 'FAILED'; raw: Record<string, unknown> }>;
}

export interface StubPayment {
  tranId: string;
  amount: string;
  currency?: string;
  riskLevel?: number;
  status?: GatewayValidation['status'];
}

/**
 * Stub for local work and tests (D-038). Stateless: the `val_id` carries what SSLCommerz' validation API would
 * return, so the API and the worker agree without shared memory.
 * shortcut: `queryTransaction` only knows payments marked with `markPaid()` in this process (tests of a lost IPN);
 * replace with the SSLCommerz adapter (sandbox) when credentials arrive.
 */
export class StubPaymentGateway implements PaymentGateway {
  readonly name = 'stub';
  private readonly paidAtGateway = new Map<string, string>(); // tranId → val_id
  constructor(private readonly env: Env) {}

  static valId(p: StubPayment) {
    return `stub.${Buffer.from(JSON.stringify(p)).toString('base64url')}`;
  }

  markPaid(p: StubPayment) {
    this.paidAtGateway.set(p.tranId, StubPaymentGateway.valId(p));
  }

  async initSession(o: Parameters<PaymentGateway['initSession']>[0]) {
    const sessionKey = randomUUID();
    const gatewayUrl = `${this.env.API_PUBLIC_URL}/api/v1/payments/stub/checkout?tran_id=${encodeURIComponent(o.tranId)}`;
    return { gatewayUrl, sessionKey, raw: { status: 'SUCCESS', sessionkey: sessionKey, GatewayPageURL: gatewayUrl } };
  }

  async validate(valId: string): Promise<GatewayValidation> {
    let p: StubPayment;
    try {
      p = JSON.parse(Buffer.from(valId.replace(/^stub\./, ''), 'base64url').toString('utf8')) as StubPayment;
    } catch {
      return this.result({ tranId: '', amount: '0.00', status: 'INVALID_TRANSACTION' }, null);
    }
    return this.result(p, valId);
  }

  async queryTransaction(tranId: string) {
    const valId = this.paidAtGateway.get(tranId);
    return valId ? [await this.validate(valId)] : [];
  }

  verifySignature(payload: Record<string, string>) {
    return payload.verify_sign !== 'bad'; // tests send 'bad' to exercise the rejection path
  }

  async refund() {
    return { gatewayRefundRef: `stub-ref-${randomUUID()}`, status: 'PROCESSING' as const, raw: {} };
  }

  async refundStatus() {
    return { status: 'COMPLETED' as const, raw: {} };
  }

  private result(p: StubPayment, valId: string | null): GatewayValidation {
    const status = p.status ?? 'VALID';
    return {
      status, tranId: p.tranId, valId, amount: p.amount, currency: p.currency ?? 'BDT', storeAmount: (Number(p.amount) * 0.975).toFixed(2),
      bankTranId: valId && `stub-bank-${p.tranId}`, riskLevel: p.riskLevel ?? 0, riskTitle: p.riskLevel ? 'Risky' : 'Safe', cardType: 'STUB-VISA', raw: { status, tran_id: p.tranId, amount: p.amount },
    };
  }
}
