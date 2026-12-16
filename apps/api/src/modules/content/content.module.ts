import { Module } from '@nestjs/common';
import { CoursesModule } from '../courses/courses.module';
import { QuizzesModule } from '../quizzes/quizzes.module';
import { CatalogController } from './catalog.controller';
import { CatalogService } from './catalog.service';
import { ContentController } from './content.controller';
import { ContentService } from './content.service';

@Module({ imports: [CoursesModule, QuizzesModule], controllers: [ContentController, CatalogController], providers: [ContentService, CatalogService], exports: [ContentService, CatalogService] })
export class ContentModule {}
