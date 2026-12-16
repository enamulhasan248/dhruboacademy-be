import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';

export class ProgressDto {
  /** Video / audio position (resume). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(86400) positionSeconds?: number;
  /** PDF page (resume). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100000) positionPage?: number;
  /** Total visible-tab seconds on this lesson so far (never decreases). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10_000_000) timeSpentSeconds?: number;
  /** Mark complete (S-06). Completion is never undone by a later beacon. */
  @IsOptional() @IsBoolean() completed?: boolean;
}
