import { Transform, Type } from 'class-transformer';
import { IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';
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

export class ContactDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(150) name: string;
  @trim() @IsEmail() @MaxLength(254) email: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(5000) message: string;
  @IsOptional() @IsIn(['en', 'bn']) locale?: 'en' | 'bn';
}

export class ContactListQuery extends PageQuery {
  @IsOptional() @IsIn(['NEW', 'HANDLED']) status?: 'NEW' | 'HANDLED';
}
