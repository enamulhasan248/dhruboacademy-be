import { Module } from '@nestjs/common';
import { CourseCache } from './course-cache';
import { StudioCoursesController } from './courses.controller';
import { CoursesService } from './courses.service';

@Module({ controllers: [StudioCoursesController], providers: [CoursesService, CourseCache], exports: [CoursesService] })
export class CoursesModule {}
