import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { HASHTAG } from '../courses/courses.dto';
import { PageQuery } from '../../common/pagination';

/** `CourseQuery` in packages/shared (web catalog filters, W1-02). */
export class CourseQueryDto extends PageQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(['en', 'bn']) language?: 'en' | 'bn';
  @IsOptional() @IsIn(['free', 'paid']) price?: 'free' | 'paid';
  @IsOptional() @IsUUID() teacherId?: string;
  @IsOptional() @Transform(({ value }) => (typeof value === 'string' ? value.trim().replace(/^#/, '').toLowerCase() : value)) @Matches(HASHTAG) tag?: string;
  @IsOptional() @IsIn(['newest', 'price_asc']) sort?: 'newest' | 'price_asc';
}

export class TeacherQueryDto extends PageQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}
