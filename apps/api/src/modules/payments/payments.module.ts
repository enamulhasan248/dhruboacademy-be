import { Module } from '@nestjs/common';
import { AdminRefundsController } from './admin-refunds.controller';
import { GatewayController } from './gateway.controller';
import { PaymentsService } from './payments.service';

@Module({ controllers: [GatewayController, AdminRefundsController], providers: [PaymentsService], exports: [PaymentsService] })
export class PaymentsModule {}
