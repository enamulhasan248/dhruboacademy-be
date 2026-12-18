import { Transform } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsNotEmpty, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

/** Unknown keys are dropped by normalizePermissions; the size cap keeps junk out. */
export class SavePermissionsDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(80, { each: true }) keys: string[];
  /** Required: permission changes are recorded in the audit log. */
  @trim() @IsString() @IsNotEmpty() @MaxLength(160) reason: string;
}

export class CopyTemplateDto {
  @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) userIds: string[];
  @IsOptional() @trim() @IsString() @MaxLength(160) reason?: string;
}

export class RoleQuery {
  @IsIn(['ADMIN', 'TEACHER']) role: 'ADMIN' | 'TEACHER';
}

export class CreateAdminDto {
  @trim() @IsEmail() @MaxLength(254) email: string;
  @trim() @IsString() @IsNotEmpty() @MaxLength(150) fullName: string;
  /** Welcome email with the sign-in link (the temporary password is never emailed). */
  @IsOptional() @IsBoolean() sendWelcome = true;
}
