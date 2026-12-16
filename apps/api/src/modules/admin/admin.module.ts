import { Module } from '@nestjs/common';
import { CommerceModule } from '../commerce/commerce.module';
import { ContentModule } from '../content/content.module';
import { CoursesModule } from '../courses/courses.module';
import { LearningModule } from '../learning/learning.module';
import { PaymentsModule } from '../payments/payments.module';
import { AdminCoursesController } from './admin-courses.controller';
import { AdminMoneyController } from './admin-money.controller';

/** Admin screens that combine several modules (each read / write still goes through the owning service). */
@Module({ imports: [CoursesModule, ContentModule, LearningModule, CommerceModule, PaymentsModule], controllers: [AdminCoursesController, AdminMoneyController] })
export class AdminModule {}
