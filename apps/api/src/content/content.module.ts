import { Module } from '@nestjs/common';
import { ContentController } from './content.controller';
import { ContentService } from './content.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { FeaturesModule } from '../features/features.module';

@Module({
  imports: [NotificationsModule, FeaturesModule],
  controllers: [ContentController],
  providers: [ContentService],
})
export class ContentModule {}
