import { Body, Controller, Delete, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { CourseRole } from '../../common/auth/decorators';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { QuestionDto, QuizSettingsDto } from './quizzes.dto';
import { QuizzesService } from './quizzes.service';

/** Quiz builder (T-05). Taking quizzes: slice 3. */
@ApiTags('studio')
@ApiBearerAuth()
@Controller()
export class QuizBuilderController {
  constructor(private readonly quizzes: QuizzesService) {}

  @CourseRole('TEACHER', 'id', 'quiz') @Get('studio/quizzes/:id')
  get(@Param('id', IdPipe) id: string) {
    return this.quizzes.studio(id);
  }

  @CourseRole('TEACHER', 'id', 'quiz') @Patch('quizzes/:id')
  update(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: QuizSettingsDto) {
    return this.quizzes.updateSettings(ctx, id, dto);
  }

  @CourseRole('TEACHER', 'id', 'quiz') @Post('quizzes/:id/questions')
  addQuestion(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: QuestionDto) {
    return this.quizzes.addQuestion(ctx, id, dto);
  }

  @CourseRole('TEACHER', 'id', 'question') @Patch('questions/:id')
  updateQuestion(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: QuestionDto) {
    return this.quizzes.updateQuestion(ctx, id, dto);
  }

  @CourseRole('TEACHER', 'id', 'question') @Delete('questions/:id')
  removeQuestion(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.quizzes.removeQuestion(ctx, id);
  }
}
