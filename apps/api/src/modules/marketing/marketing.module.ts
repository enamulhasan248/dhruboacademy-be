import { Global, Module } from '@nestjs/common';
import { AdminMarketingController, MarketingController } from './marketing.controller';
import { MarketingService } from './marketing.service';

@Global()
@Module({ controllers: [MarketingController, AdminMarketingController], providers: [MarketingService], exports: [MarketingService] })
export class MarketingModule {}
