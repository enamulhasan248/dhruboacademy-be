import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNotEmpty, IsString, IsUUID, MaxLength, Min } from 'class-validator';
import type { MediaKind } from './media.service';

export class CreateUploadDto {
  @IsUUID() courseId: string;
  @IsIn(['VIDEO', 'PDF', 'IMAGE', 'FILE']) kind: MediaKind;
  @IsString() @IsNotEmpty() @MaxLength(255) filename: string;
  @IsString() @IsNotEmpty() @MaxLength(127) mimeType: string;
  @Type(() => Number) @IsInt() @Min(1) sizeBytes: number;
}

export class MediaUrlQuery {
  /** The lesson the file is shown in (access is decided per lesson). */
  @IsUUID() nodeId: string;
}
