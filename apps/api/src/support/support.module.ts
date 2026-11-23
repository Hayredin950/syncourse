import { Module } from '@nestjs/common';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

/**
 * Support data + the public contact card. Deliberately free of a Telegram
 * import: the bot and the admin console inject SupportService, so delivery
 * stays in their hands and there is no module cycle.
 */
@Module({
  controllers: [SupportController],
  providers: [SupportService],
  exports: [SupportService],
})
export class SupportModule {}
