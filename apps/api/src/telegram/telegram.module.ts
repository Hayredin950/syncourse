import { Module } from '@nestjs/common';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { TelegramIngestModule } from '../telegram-ingest/telegram-ingest.module';
import { SupportModule } from '../support/support.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { PaymentsModule } from '../payments/payments.module';
import { TelegramController } from './telegram.controller';
import { ContentGuardService } from './content-guard.service';
import { TelegramService } from './telegram.service';

@Module({
  // The watcher lives in telegram-ingest; the bot only renders its drafts.
  imports: [CloudinaryModule, TelegramIngestModule, SupportModule, PipelineModule, PaymentsModule],
  controllers: [TelegramController],
  providers: [TelegramService, ContentGuardService],
  exports: [TelegramService, ContentGuardService],
})
export class TelegramModule {}
