import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));
/** People paste the whole `<meta … content="CODE">` tag, or `google-site-verification=CODE`: keep only the code. */
const code = () => Transform(({ value }) => (typeof value === 'string' ? (/content=["']([^"']*)["']/i.exec(value)?.[1] ?? value).trim().replace(/^(google-site|facebook-domain)-verification=/, '') : value));

export class MarketingDto {
  @IsBoolean() enabled: boolean;
  /** Empty only while tracking is off. */
  @trim() @Matches(/^(\d{5,20})?$/) pixelId: string;
  /** Empty = keep the saved one. */
  @IsOptional() @trim() @IsString() @MaxLength(1000) accessToken?: string;
  @trim() @Matches(/^[A-Za-z0-9]{0,40}$/) testEventCode: string;
  @code() @Matches(/^[\w-]{0,200}$/) domainCode: string;
  @code() @Matches(/^[\w-]{0,200}$/) googleCode: string;
}
