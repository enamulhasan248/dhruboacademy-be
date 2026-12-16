import { Module } from '@nestjs/common';
import { ContentModule } from '../content/content.module';
import { CourseStudentsController, LearningController } from './learning.controller';
import { LearningService } from './learning.service';

@Module({ imports: [ContentModule], controllers: [LearningController, CourseStudentsController], providers: [LearningService], exports: [LearningService] })
export class LearningModule {}
