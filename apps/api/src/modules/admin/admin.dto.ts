import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class AdminCourseQuery extends PageQuery {
  @IsOptional() @IsIn(['DRAFT', 'PUBLISHED', 'UNPUBLISHED']) status?: 'DRAFT' | 'PUBLISHED' | 'UNPUBLISHED';
  /** true = soft-deleted courses only. */
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() deleted?: boolean;
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class ReassignAdminDto {
  @IsUUID() userId: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class DeletedQuery {
  @IsOptional() @IsUUID() courseId?: string;
}

export class GrantDto {
  @IsUUID() userId: string;
  @IsUUID() courseId: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class EnrollmentQuery extends PageQuery {
  @IsOptional() @IsUUID() courseId?: string;
  @IsOptional() @IsUUID() userId?: string;
  @IsOptional() @IsIn(['ACTIVE', 'REVOKED']) status?: 'ACTIVE' | 'REVOKED';
}

export class AdminReasonDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class NoteDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(1000) note: string;
}

export class PeriodQuery {
  /** YYYY-MM-DD (Asia/Dhaka days). Default: the last 30 days. */
  @IsOptional() @Type(() => String) @IsString() from?: string;
  @IsOptional() @Type(() => String) @IsString() to?: string;
  @IsOptional() @IsUUID() courseId?: string;
}
