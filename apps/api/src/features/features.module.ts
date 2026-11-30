import { Module } from '@nestjs/common';
import { AdminModule } from '../admin/admin.module';
import { FeatureService } from './features.service';
import { AdminFeaturesController, FeaturesController } from './features.controller';

@Module({
  imports: [AdminModule],
  controllers: [FeaturesController, AdminFeaturesController],
  providers: [FeatureService],
  exports: [FeatureService],
})
export class FeaturesModule {}
