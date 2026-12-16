import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
import { PageQuery } from '../../common/pagination';

export class CouponCheckDto {
  @IsUUID() courseId: string;
  @IsString() @IsNotEmpty() @MaxLength(40) code: string;
}

export class CreateOrderDto {
  @IsUUID() courseId: string;
  /** The price the page showed (BDT). The DB refuses a stale one (PRICE_MISMATCH) and recomputes every amount. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(500000) expectedPrice: number;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string;
}

export class OrderListQuery extends PageQuery {
  @IsOptional() @IsIn(['PENDING', 'PAID', 'CANCELLED', 'EXPIRED', 'PARTIALLY_REFUNDED', 'REFUNDED']) status?: string;
}

export class CreateRefundDto {
  @IsUUID() orderId: string;
  /** Default: the order's captured payment. Give it to refund a DUPLICATE / REJECTED payment. */
  @IsOptional() @IsUUID() paymentId?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount: number;
  @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
  @IsIn(['GATEWAY', 'MANUAL']) method: 'GATEWAY' | 'MANUAL';
  /** Default: true for a full refund. */
  @IsOptional() @IsBoolean() revokeAccess?: boolean;
  /** Past the 7-day window (needs overrideReason). */
  @IsOptional() @IsBoolean() overrideWindow?: boolean;
  @IsOptional() @IsString() @MaxLength(500) overrideReason?: string;
  /** Manual refunds: the bKash / bank reference completes the refund at once. */
  @IsOptional() @IsString() @MaxLength(150) externalReference?: string;
}

export class CompleteRefundDto {
  @IsString() @IsNotEmpty() @MaxLength(150) externalReference: string;
}

export class RefundListQuery extends PageQuery {
  @IsOptional() @IsIn(['REQUESTED', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED']) status?: string;
}
