import { Module } from '@nestjs/common';
import { AdminPayoutsController, StudioEarningsController } from './payouts.controller';
import { PayoutsService } from './payouts.service';

@Module({ controllers: [AdminPayoutsController, StudioEarningsController], providers: [PayoutsService], exports: [PayoutsService] })
export class PayoutsModule {}
