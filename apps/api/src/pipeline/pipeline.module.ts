import { Module } from '@nestjs/common';
import { PipelineService } from './pipeline.service';
import { PipelineWatchdogService } from './pipeline-watchdog.service';

/**
 * A tiny module with no controllers: it exists so any ingest path can inject
 * the "something changed" trigger without importing the Telegram modules that
 * would create a cycle (telegram-ingest → telegram → pipeline).
 */
@Module({
  providers: [PipelineService, PipelineWatchdogService],
  exports: [PipelineService],
})
export class PipelineModule {}
