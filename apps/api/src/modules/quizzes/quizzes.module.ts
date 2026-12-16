import { Module } from '@nestjs/common';
import { AttemptsController } from './attempts.controller';
import { AttemptsService } from './attempts.service';
import { QuizBuilderController } from './quizzes.controller';
import { QuizzesService } from './quizzes.service';

@Module({ controllers: [QuizBuilderController, AttemptsController], providers: [QuizzesService, AttemptsService], exports: [QuizzesService, AttemptsService] })
export class QuizzesModule {}
