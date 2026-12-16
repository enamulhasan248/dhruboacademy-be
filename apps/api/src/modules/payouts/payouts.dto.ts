import { Transform, Type } from 'class-transformer';
import { IsDate, IsIn, IsNotEmpty, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min, NotEquals } from 'class-validator';
import { PageQuery } from '../../common/pagination';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class ShareQuery {
  @IsOptional() @IsUUID() courseId?: string;
}

export class SetShareDto {
  @IsUUID() courseId: string;
  @IsUUID() teacherId: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) sharePercent: number;
  /** Default: now. */
  @IsOptional() @Type(() => Date) @IsDate() effectiveFrom?: Date;
  @IsOptional() @trim() @IsString() @MaxLength(500) note?: string;
}

export class PayoutDto {
  @IsUUID() teacherId: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) amount: number;
  @IsIn(['BANK_TRANSFER', 'BKASH', 'NAGAD', 'ROCKET', 'CASH', 'OTHER']) method: 'BANK_TRANSFER' | 'BKASH' | 'NAGAD' | 'ROCKET' | 'CASH' | 'OTHER';
  @IsOptional() @trim() @IsString() @MaxLength(150) reference?: string;
  @IsOptional() @Type(() => Date) @IsDate() paidAt?: Date;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class AdjustmentDto {
  @IsUUID() teacherId: string;
  @IsUUID() courseId: string;
  /** Positive adds to what the teacher is owed, negative takes away. */
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @NotEquals(0) @Min(-1_000_000) @Max(1_000_000) amount: number;
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) note: string;
}

export class CancelPayoutDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class LedgerQuery extends PageQuery {}
