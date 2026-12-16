import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PageQuery } from '../../common/pagination';

/** `CourseQuery` in packages/shared (web catalog filters, W1-02). */
export class CourseQueryDto extends PageQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsIn(['en', 'bn']) language?: 'en' | 'bn';
  @IsOptional() @IsIn(['free', 'paid']) price?: 'free' | 'paid';
  @IsOptional() @IsUUID() teacherId?: string;
  @IsOptional() @IsIn(['newest', 'price_asc']) sort?: 'newest' | 'price_asc';
}

export class TeacherQueryDto extends PageQuery {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
}
