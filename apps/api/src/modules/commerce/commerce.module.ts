import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module';
import { PaymentsModule } from '../payments/payments.module';
import { CommerceEmails } from './commerce-emails';
import { CommerceController } from './commerce.controller';
import { CommerceService } from './commerce.service';

@Module({ imports: [AnalyticsModule, PaymentsModule], controllers: [CommerceController], providers: [CommerceService, CommerceEmails], exports: [CommerceService] })
export class CommerceModule {}
