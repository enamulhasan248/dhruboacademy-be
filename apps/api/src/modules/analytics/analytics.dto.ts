import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsIn, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';

export class TouchDto {
  @IsUUID() anonId: string;
  @IsOptional() @IsString() @MaxLength(100) utmSource?: string;
  @IsOptional() @IsString() @MaxLength(100) utmMedium?: string;
  @IsOptional() @IsString() @MaxLength(150) utmCampaign?: string;
  @IsOptional() @IsString() @MaxLength(150) utmContent?: string;
  @IsOptional() @IsString() @MaxLength(150) utmTerm?: string;
  @IsOptional() @IsString() @MaxLength(255) fbclid?: string;
  @IsOptional() @IsString() @MaxLength(255) gclid?: string;
  @IsOptional() @IsString() @MaxLength(255) ttclid?: string;
  @IsOptional() @IsString() @MaxLength(1000) referrer?: string;
  @IsString() @MaxLength(1000) @Matches(/^\//) landingPath: string;
}

export class EventDto {
  /** Client-made UUID: a re-sent batch is de-duplicated. */
  @IsUUID() eventUid: string;
  @IsIn(['page_view', 'page_leave', 'course_view', 'lesson_view', 'checkout_start', 'search']) name: string;
  @IsUUID() anonId: string;
  @IsOptional() @IsDateString() occurredAt?: string;
  @IsOptional() @IsString() @MaxLength(64) sessionId?: string;
  @IsOptional() @IsString() @MaxLength(1000) pagePath?: string;
  @IsOptional() @IsUUID() courseId?: string;
  @IsOptional() @IsUUID() nodeId?: string;
  /** Visible-tab milliseconds (page_leave). */
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(86_400_000) engagedMs?: number;
  @IsOptional() @IsObject() properties?: Record<string, unknown>;
}

export class EventsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(50) @ValidateNested({ each: true }) @Type(() => EventDto) events: EventDto[];
}

export class AdSpendDto {
  @Matches(/^\d{4}-\d{2}-\d{2}$/) spendDate: string;
  @IsIn(['DIRECT', 'ORGANIC_SEARCH', 'FACEBOOK', 'INSTAGRAM', 'YOUTUBE', 'TIKTOK', 'LINKEDIN', 'GOOGLE_ADS', 'EMAIL', 'REFERRAL', 'OTHER']) channel: string;
  @IsOptional() @IsString() @MaxLength(150) campaign?: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class UpdateAdSpendDto {
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) amount?: number;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class AnalyticsQuery {
  /** YYYY-MM-DD, Asia/Dhaka. Default: the last 30 days. */
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
  @IsOptional() @IsUUID() courseId?: string;
}
