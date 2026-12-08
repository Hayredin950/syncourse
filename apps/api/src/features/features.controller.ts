import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, MaxLength } from 'class-validator';
import { Public } from '../common/public.decorator';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { AdminAuditInterceptor } from '../admin/admin-audit.interceptor';
import { StaffGuard } from '../common/staff.guard';
import { FeatureService } from './features.service';

class FeatureStageDto {
  @IsOptional()
  @IsIn(['admin', 'public', 'off'])
  stage?: 'admin' | 'public' | 'off';

  @IsOptional()
  @IsString()
  @MaxLength(80)
  label?: string;

  @IsOptional()
  @IsString()
  @MaxLength(400)
  description?: string;

  @IsOptional()
  @IsString()
  categorySlug?: string | null;

  @IsOptional()
  @IsString()
  deepLink?: string | null;

  @IsOptional()
  @IsBoolean()
  announceOnRelease?: boolean;

  @IsOptional()
  @IsInt()
  sortOrder?: number;
}

/**
 * The feature gate every client reads at startup.
 *
 * Public on purpose: a signed-out visitor must be told what exists so the web
 * and mobile shells can hide an unreleased shelf before asking anyone to sign
 * in. A bearer token, when present, is still read so staff see their previews
 * and a reader receives the one release notice they have not dismissed.
 */
@Controller('features')
export class FeaturesController {
  constructor(private readonly features: FeatureService) {}

  @Public()
  @Get()
  catalog(@CurrentUser() user?: AuthUser) {
    return this.features.catalog(user?.id);
  }

  @Post('releases/:id/seen')
  seen(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.features.markReleaseSeen(user.id, id);
  }
}

/** Staff controls for pulling an unfinished shelf back to admin-only. */
@Controller('admin/features')
@UseGuards(StaffGuard)
@UseInterceptors(AdminAuditInterceptor)
export class AdminFeaturesController {
  constructor(private readonly features: FeatureService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.features.adminList(user.id);
  }

  @Patch(':key')
  setStage(@CurrentUser() user: AuthUser, @Param('key') key: string, @Body() dto: FeatureStageDto) {
    return this.features.setStage(user.id, key, dto);
  }
}
