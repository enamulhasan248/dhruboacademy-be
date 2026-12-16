import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IdPipe } from '../../common/ids';
import { Ctx, type RequestCtx } from '../../common/request-context';
import { MyAttemptsQuery, SaveAnswersDto } from './attempts.dto';
import { AttemptsService } from './attempts.service';

/** S-05 (api-contract.md Quizzes — student). */
@ApiTags('quizzes')
@ApiBearerAuth()
@Controller()
export class AttemptsController {
  constructor(private readonly attempts: AttemptsService) {}

  @Get('quizzes/:id')
  overview(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.attempts.overview(ctx, id);
  }

  @Post('quizzes/:id/attempts')
  start(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.attempts.start(ctx, id);
  }

  @Get('attempts/:id')
  get(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.attempts.view(id, ctx);
  }

  @HttpCode(204) @Put('attempts/:id/answers')
  async save(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string, @Body() dto: SaveAnswersDto) {
    await this.attempts.saveAnswers(ctx, id, dto.answers);
  }

  @HttpCode(200) @Post('attempts/:id/submit')
  submit(@Ctx() ctx: RequestCtx, @Param('id', IdPipe) id: string) {
    return this.attempts.submit(ctx, id);
  }

  @Get('me/attempts')
  mine(@Ctx() ctx: RequestCtx, @Query() q: MyAttemptsQuery) {
    return this.attempts.mine(ctx, q.quizId);
  }
}
