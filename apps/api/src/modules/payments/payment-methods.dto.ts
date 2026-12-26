import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const clean = (v: string) => v.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x9e6)).replace(/[\s+()-]/g, '');
/** "+880 1712-345678", "8801712345678" and Bangla digits all become 01712345678. */
export const bdMobile = (v: unknown) => (typeof v === 'string' ? clean(v).replace(/^88(?=01)/, '') : v);
/** Spaces and small letters come from copying the SMS by hand. */
export const trxId = (v: unknown) => (typeof v === 'string' ? clean(v).toUpperCase() : v);

export class BkashSettingsDto {
  @IsBoolean() enabled: boolean;
  /** Empty only while bKash is off. */
  @Transform(({ value }) => bdMobile(value)) @Matches(/^(01[3-9]\d{8})?$/) number: string;
  @IsIn(['PERSONAL', 'MERCHANT']) accountType: 'PERSONAL' | 'MERCHANT';
  @IsOptional() @IsString() @MaxLength(500) qrUrl?: string | null;
  @IsOptional() @IsString() @MaxLength(500) @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value)) instructions?: string | null;
}

export class BkashPaymentDto {
  @Transform(({ value }) => bdMobile(value)) @Matches(/^01[3-9]\d{8}$/) payerNumber: string;
  @Transform(({ value }) => trxId(value)) @Matches(/^[A-Z0-9]{8,20}$/) transactionId: string;
}
