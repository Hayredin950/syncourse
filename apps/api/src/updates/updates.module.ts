import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module';
import { AdminUpdatesController, UpdatesController } from './updates.controller';
import { UpdatesService } from './updates.service';

@Module({
  imports: [AdminModule],
  controllers: [UpdatesController, AdminUpdatesController],
  providers: [UpdatesService],
  exports: [UpdatesService],
})
export class UpdatesModule {}
