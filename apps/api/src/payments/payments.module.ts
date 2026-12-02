import { Module } from '@nestjs/common';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { PricingService } from './pricing.service';
import { AccessService } from './access.service';
import { TikurPayClient } from './tikurpay.client';

@Module({
  controllers: [PaymentsController],
  providers: [PaymentsService, PricingService, AccessService, TikurPayClient],
  exports: [PaymentsService, PricingService, AccessService],
})
export class PaymentsModule {}
