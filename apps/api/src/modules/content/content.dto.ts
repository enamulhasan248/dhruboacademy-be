import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayNotEmpty, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { SORT_KEY } from '../../common/ids';

const trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value));

export class CreateNodeDto {
  @IsUUID() courseId: string;
  /** null for a chapter at the root. */
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsIn(['CHAPTER', 'SECTION', 'SUBSECTION', 'LESSON', 'QUIZ']) nodeType: 'CHAPTER' | 'SECTION' | 'SUBSECTION' | 'LESSON' | 'QUIZ';
  @trim() @IsString() @IsNotEmpty() @MaxLength(255) title: string;
  /** fractional-indexing key between its neighbours. */
  @Matches(SORT_KEY) sortKey: string;
}

export class UpdateNodeDto {
  @Type(() => Number) @IsInt() @Min(0) lockVersion: number;
  /** Not for lessons: a lesson's title comes from its revision at publish. */
  @IsOptional() @trim() @IsString() @IsNotEmpty() @MaxLength(255) title?: string;
  /** Move: new parent (null = root, chapters only). */
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @Matches(SORT_KEY) sortKey?: string;
  /** T-08, lessons only. */
  @IsOptional() @IsBoolean() isFreePreview?: boolean;
}

export class PublishNodesDto {
  @IsArray() @ArrayNotEmpty() @ArrayMaxSize(5000) @IsUUID(undefined, { each: true }) nodeIds: string[];
}

export class AttachmentDto {
  @IsUUID() mediaAssetId: string;
  @IsOptional() @IsString() @MaxLength(255) label?: string;
}

export class DraftDto {
  /** Required when a draft already exists (409 STALE_WRITE on a mismatch). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) lockVersion?: number;
  @trim() @IsString() @IsNotEmpty() @MaxLength(255) title: string;
  @IsIn(['TEXT', 'PDF', 'VIDEO', 'IMAGE', 'FILE']) contentKind: 'TEXT' | 'PDF' | 'VIDEO' | 'IMAGE' | 'FILE';
  /** Tiptap JSON (text body or the caption of a media lesson). */
  @IsOptional() @IsObject() body?: Record<string, unknown> | null;
  @IsOptional() @IsUUID() mediaAssetId?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) estimatedMinutes?: number | null;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => AttachmentDto) attachments?: AttachmentDto[];
}

export class RestoreDto {
  @trim() @IsString() @IsNotEmpty() @MaxLength(500) reason: string;
}

export class RestoreRequestDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
