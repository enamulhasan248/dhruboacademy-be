import { Module } from '@nestjs/common';
import { AdminRefundsController } from './admin-refunds.controller';
import { GatewayController } from './gateway.controller';
import { AdminPaymentMethodsController, PaymentMethodsController } from './payment-methods.controller';
import { PaymentMethodsService } from './payment-methods.service';
import { PaymentsService } from './payments.service';

@Module({ controllers: [GatewayController, AdminRefundsController, PaymentMethodsController, AdminPaymentMethodsController], providers: [PaymentsService, PaymentMethodsService], exports: [PaymentsService] })
export class PaymentsModule {}
