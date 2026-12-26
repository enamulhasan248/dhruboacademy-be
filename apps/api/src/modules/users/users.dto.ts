import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsEmail, IsIn, IsInt, IsNotEmpty, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { PageQuery } from '../../common/pagination';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class UpdateMeDto {
  @IsOptional() @trim() @IsString() @IsNotEmpty() @MaxLength(150) fullName?: string;
  @IsOptional() @IsIn(['en']) preferredLocale?: 'en';
  @IsOptional() @IsString() @MaxLength(5000) bio?: string;
  /** Teacher one-liner (Brief Q2). */
  @IsOptional() @trim() @IsString() @MaxLength(160) headline?: string;
  /** null removes the photo; set a photo with POST /me/avatar + complete. */
  @IsOptional() @IsIn([null]) avatarMediaId?: null;
  /** Staff only; students cannot change it. Changing it clears verification and sends a new link (V-05). */
  @IsOptional() @trim() @IsEmail() @MaxLength(254) email?: string;
}

export class CreateTeacherDto {
  @trim() @IsEmail() @MaxLength(254) email: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(150) fullName: string;
  @IsOptional() @IsIn(['en']) preferredLocale = 'en' as const;
  @IsOptional() @IsString() @MaxLength(5000) bio?: string;
  @IsOptional() @trim() @IsString() @MaxLength(160) headline?: string;
  @IsBoolean() sendWelcome: boolean;
}

export class ReasonDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class ResetPasswordDto {
  @IsIn(['email', 'temp']) mode: 'email' | 'temp';
}

export class UserListQuery extends PageQuery {
  @IsOptional() @IsIn(['STUDENT', 'TEACHER', 'PLATFORM_ADMIN']) role?: 'STUDENT' | 'TEACHER' | 'PLATFORM_ADMIN';
  @IsOptional() @IsIn(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']) status?: 'ACTIVE' | 'SUSPENDED' | 'DEACTIVATED';
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class AvatarUploadDto {
  @IsString() @IsNotEmpty() @MaxLength(255) filename: string;
  @IsString() @IsNotEmpty() @MaxLength(127) mimeType: string;
  @Type(() => Number) @IsInt() @Min(1) sizeBytes: number;
}
