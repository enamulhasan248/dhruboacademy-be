import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDate, IsIn, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export class CreateCourseDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(255) title: string;
  @IsIn(['en', 'bn']) language: 'en' | 'bn';
  /** Generated from the title when omitted. */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @Matches(SLUG) @MaxLength(160) slug?: string;
  @IsOptional() @trim() @IsString() @MaxLength(500) subtitle?: string;
  /** Tiptap JSON document (never HTML). */
  @IsOptional() @IsObject() overview?: Record<string, unknown>;
}

export class UpdateCourseDto {
  @Type(() => Number) @IsInt() @Min(0) lockVersion: number;
  @IsOptional() @trim() @IsString() @IsNotEmpty() @MaxLength(255) title?: string;
  @IsOptional() @trim() @IsString() @MaxLength(500) subtitle?: string;
  @IsOptional() @IsObject() overview?: Record<string, unknown>;
  @IsOptional() @IsUUID() thumbnailMediaId?: string;
  /** Old slug keeps redirecting (DB). */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @Matches(SLUG) @MaxLength(160) slug?: string;
  @IsOptional() @IsIn(['en', 'bn']) language?: 'en' | 'bn';
  /** Course admin only (CA-03). BDT; 0 = free; 1–9 refused (gateway minimum). */
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(500000) price?: number;
}

export class ReasonOptionalDto {
  @IsOptional() @trim() @IsString() @MaxLength(500) reason?: string;
}

export class DeleteCourseDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class AddTeacherDto {
  @IsUUID() userId: string;
}

export class TeacherSearchQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class CouponDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toUpperCase() : value)) @Matches(/^[A-Z0-9_-]{3,40}$/) code: string;
  @IsIn(['PERCENT', 'FIXED']) discountType: 'PERCENT' | 'FIXED';
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) discountValue: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) maxDiscountAmount?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) minOrderAmount?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) maxRedemptions?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) perUserLimit?: number;
  @IsOptional() @Type(() => Date) @IsDate() startsAt?: Date;
  @IsOptional() @Type(() => Date) @IsDate() endsAt?: Date;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

export class UpdateCouponDto {
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) maxRedemptions?: number;
  @IsOptional() @Type(() => Date) @IsDate() endsAt?: Date;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) discountValue?: number;
}
