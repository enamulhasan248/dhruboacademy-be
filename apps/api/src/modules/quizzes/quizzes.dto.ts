import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNotEmpty, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { SORT_KEY } from '../../common/ids';

export class QuizSettingsDto {
  @Type(() => Number) @IsInt() @Min(0) lockVersion: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) passPercent?: number;
  @IsOptional() @IsBoolean() shuffleQuestions?: boolean;
  @IsOptional() @IsBoolean() shuffleOptions?: boolean;
  @IsOptional() @IsBoolean() showCorrectAnswers?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(30) @Max(86400) timeLimitSeconds?: number | null;
  /** null = unlimited. Quizzes never block progress (S-05). */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) maxAttempts?: number | null;
}

export class OptionDto {
  /** Existing option to keep; omitted = new option. Options left out of an update are retired (soft delete). */
  @IsOptional() @IsUUID() id?: string;
  @IsString() @IsNotEmpty() @MaxLength(1000) label: string;
  @IsBoolean() isCorrect: boolean;
  @Matches(SORT_KEY) sortKey: string;
}

export class QuestionDto {
  @IsIn(['SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE']) questionType: 'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'TRUE_FALSE';
  /** Tiptap JSON. */
  @IsObject() prompt: Record<string, unknown>;
  @IsOptional() @IsObject() explanation?: Record<string, unknown> | null;
  @IsOptional() @IsUUID() mediaAssetId?: string | null;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100) points?: number;
  @Matches(SORT_KEY) sortKey: string;
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => OptionDto) options: OptionDto[];
}
