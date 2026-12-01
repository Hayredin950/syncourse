import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PricingService } from './pricing.service';
import { TikurPayClient } from './tikurpay.client';

@Module({
  controllers: [PaymentsController],
  providers: [PaymentsService, PricingService, TikurPayClient],
  exports: [PaymentsService, PricingService],
})
export class PaymentsModule {}
