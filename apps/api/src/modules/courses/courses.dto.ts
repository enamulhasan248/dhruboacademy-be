import { applyDecorators } from '@nestjs/common';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDate, IsIn, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const HASHTAG = /^[a-z0-9_]{2,30}$/;
export const HASHTAG_MAX = 10;
/** '#Physics' -> 'physics'; duplicates dropped. Rules are checked after (HASHTAG, HASHTAG_MAX). */
const hashtags = () =>
  Transform(({ value }) => (Array.isArray(value) ? [...new Set(value.map((v) => (typeof v === 'string' ? v.trim().replace(/^#/, '').toLowerCase() : v)))] : value));
const Hashtags = () => applyDecorators(hashtags(), IsOptional(), IsArray(), ArrayMaxSize(HASHTAG_MAX), Matches(HASHTAG, { each: true }));

export class CreateCourseDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(255) title: string;
  /** Bangla was removed as a choice (2026-12-18); older Bangla courses keep theirs. */
  @IsOptional() @IsIn(['en']) language = 'en' as const;
  /** Generated from the title when omitted. */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @Matches(SLUG) @MaxLength(160) slug?: string;
  @IsOptional() @trim() @IsString() @MaxLength(500) subtitle?: string;
  /** Tiptap JSON document (never HTML). */
  @IsOptional() @IsObject() overview?: Record<string, unknown>;
  @Hashtags() hashtags?: string[];
}

export class UpdateCourseDto {
  @Type(() => Number) @IsInt() @Min(0) lockVersion: number;
  @IsOptional() @trim() @IsString() @IsNotEmpty() @MaxLength(255) title?: string;
  @IsOptional() @trim() @IsString() @MaxLength(500) subtitle?: string;
  @IsOptional() @IsObject() overview?: Record<string, unknown>;
  @IsOptional() @IsUUID() thumbnailMediaId?: string;
  @Hashtags() hashtags?: string[];
  /** Old slug keeps redirecting (DB). */
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @Matches(SLUG) @MaxLength(160) slug?: string;
  @IsOptional() @IsIn(['en']) language?: 'en';
  /** Course admin or platform admin (CA-03, D-057). BDT; 0 = free; 1–9 refused (gateway minimum). */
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
