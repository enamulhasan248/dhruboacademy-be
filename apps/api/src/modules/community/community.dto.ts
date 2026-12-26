import { Transform, Type } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateIf } from 'class-validator';
import { PageQuery } from '../../common/pagination';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class ReviewDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating: number;
  @IsOptional() @trim() @IsString() @MaxLength(2000) body?: string;
}

export class ReviewListQuery extends PageQuery {
  @IsOptional() @IsUUID() courseId?: string;
  /** Home page strip: only 4–5 star reviews. */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) minRating?: number;
}

export class AdminReviewQuery extends PageQuery {
  @IsOptional() @IsUUID() courseId?: string;
  @IsOptional() @IsIn(['VISIBLE', 'HIDDEN']) status?: 'VISIBLE' | 'HIDDEN';
}

/** Bangladeshi mobile in any common spelling: 01XXXXXXXXX, +880 1XXX-XXXXXX, 8801… */
export const BD_PHONE = /^(\+?880|0)?1[3-9]\d{8}$/;

export class ContactDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(150) name: string;
  /** Email or phone: at least one (W1-28 "Email or Phone"). */
  @ValidateIf((o: ContactDto) => o.email !== undefined || o.phone === undefined) @trim() @IsEmail() @MaxLength(254) email?: string;
  @ValidateIf((o: ContactDto) => o.phone !== undefined)
  @Transform(({ value }) => (typeof value === 'string' ? value.replace(/[\s-]/g, '') : value))
  @Matches(BD_PHONE)
  phone?: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(5000) message: string;
  @IsOptional() @IsIn(['en']) locale?: 'en';
  /** The browser's Pixel event id, so Meta counts the message once. */
  @IsOptional() @IsUUID() eventId?: string;
}

export class ContactListQuery extends PageQuery {
  @IsOptional() @IsIn(['NEW', 'HANDLED']) status?: 'NEW' | 'HANDLED';
}
