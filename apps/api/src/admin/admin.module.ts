import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminAuditInterceptor } from './admin-audit.interceptor';
import { AdminService } from './admin.service';
import { CloudinaryModule } from '../cloudinary/cloudinary.module';
import { TelegramModule } from '../telegram/telegram.module';
import { SupportModule } from '../support/support.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { PaymentsModule } from '../payments/payments.module';

@Module({
  // Cloudinary signs browser-direct uploads; Telegram backs the file-linking
  // console, so the bot's commands and the web share one implementation.
  imports: [CloudinaryModule, TelegramModule, SupportModule, PipelineModule, PaymentsModule],
  controllers: [AdminController],
  providers: [AdminService, AdminAuditInterceptor],
  exports: [AdminService, AdminAuditInterceptor],
})
export class AdminModule {}
