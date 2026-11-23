import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module';
import { AdminPromotionsController, PromotionsController } from './promotions.controller';
import { PromotionsService } from './promotions.service';

@Module({
  imports: [AdminModule],
  controllers: [PromotionsController, AdminPromotionsController],
  providers: [PromotionsService],
  exports: [PromotionsService],
})
export class PromotionsModule {}
