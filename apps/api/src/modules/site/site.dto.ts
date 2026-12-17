import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

/** The content's own shape is checked by checkContent (site-content.ts). */
export class SiteDraftDto {
  @IsObject() content: Record<string, unknown>;
}

export class SitePublishDto {
  @IsObject() content: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(120) note?: string;
  /** The live version the editor started from (0 = never published). */
  @Type(() => Number) @IsInt() @Min(0) baseVersion: number;
}

export const SITE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export class SiteImageUploadDto {
  @IsString() @IsNotEmpty() @MaxLength(255) filename: string;
  @IsIn(['image/jpeg', 'image/png', 'image/webp']) mimeType: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(SITE_IMAGE_MAX_BYTES) sizeBytes: number;
}
