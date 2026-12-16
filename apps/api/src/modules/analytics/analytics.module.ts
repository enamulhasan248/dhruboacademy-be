import { Module } from '@nestjs/common';
import { AdminAnalyticsController } from './admin-analytics.controller';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { ReportsService } from './reports.service';
import { RollupService } from './rollup.service';

@Module({ controllers: [AnalyticsController, AdminAnalyticsController], providers: [AnalyticsService, RollupService, ReportsService], exports: [AnalyticsService, RollupService] })
export class AnalyticsModule {}
