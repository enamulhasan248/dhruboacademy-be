import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsOptional, IsUUID, ValidateNested } from 'class-validator';

export class AnswerDto {
  @IsUUID() questionId: string;
  @IsArray() @ArrayMaxSize(10) @IsUUID('all', { each: true }) selectedOptionIds: string[];
}

export class SaveAnswersDto {
  @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AnswerDto) answers: AnswerDto[];
}

export class MyAttemptsQuery {
  @IsOptional() @IsUUID() quizId?: string;
}
