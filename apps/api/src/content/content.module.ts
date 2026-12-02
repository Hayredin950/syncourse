import { Module } from '@nestjs/common';
import { ContentController } from './content.controller';
import { ContentService } from './content.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { FeaturesModule } from '../features/features.module';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  imports: [NotificationsModule, FeaturesModule, PaymentsModule],
  controllers: [ContentController],
  providers: [ContentService],
})
export class ContentModule {}
