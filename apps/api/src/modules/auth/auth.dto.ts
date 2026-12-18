import { Transform } from 'class-transformer';
import { IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class RegisterDto {
  @trim() @IsEmail() @MaxLength(254) email: string;
  /** Policy (length, common list) is checked in the service → VALIDATION_FAILED { password: TOO_SHORT | TOO_COMMON }. */
  @IsString() @IsNotEmpty() @MaxLength(128) password: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(150) fullName: string;
  @IsOptional() @IsIn(['en']) preferredLocale = 'en' as const;
  /** First-party `anon_id` cookie (UUID) to link attribution touches (X-06). */
  @IsOptional() @IsUUID() anonId?: string;
}

export class LoginDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(254) email: string;
  @IsString() @IsNotEmpty() @MaxLength(128) password: string;
}

export class TokenDto {
  @IsString() @IsNotEmpty() @MaxLength(100) token: string;
}

export class EmailDto {
  @trim() @IsEmail() @MaxLength(254) email: string;
}

export class ResetDto {
  @IsString() @IsNotEmpty() @MaxLength(100) token: string;
  @IsString() @IsNotEmpty() @MaxLength(128) password: string;
}

export class ChangePasswordDto {
  @IsString() @IsNotEmpty() @MaxLength(128) currentPassword: string;
  @IsString() @IsNotEmpty() @MaxLength(128) newPassword: string;
}
