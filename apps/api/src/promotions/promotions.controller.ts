import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsInt, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { Public } from '../common/public.decorator';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { AdminAuditInterceptor } from '../admin/admin-audit.interceptor';
import { StaffGuard } from '../common/staff.guard';
import { PromotionsService } from './promotions.service';

class PromotionDto {
  @IsOptional()
  @IsString()
  kind?: string;

  @IsString()
  @MaxLength(160)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  body?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  imageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  linkUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  ctaLabel?: string;

  @IsOptional()
  @IsString()
  placement?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsString()
  startsAt?: string | null;

  @IsOptional()
  @IsString()
  endsAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  frequencyHours?: number;
}

class PromotionPatchDto {
  @IsOptional()
  @IsString()
  kind?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  body?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  imageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  linkUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60)
  ctaLabel?: string;

  @IsOptional()
  @IsString()
  placement?: string;

  @IsOptional()
  @IsBoolean()
  active?: boolean;

  @IsOptional()
  @IsString()
  startsAt?: string | null;

  @IsOptional()
  @IsString()
  endsAt?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  frequencyHours?: number;
}

/** Public banner feed. The client applies the per-browser frequency cap. */
@Controller('promotions')
export class PromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Public()
  @Get()
  list(@Query('placement') placement?: string) {
    return this.promotions.listPublic(placement ?? 'home');
  }

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post(':id/view')
  view(@Param('id') id: string) {
    return this.promotions.track(id, 'view');
  }

  @Public()
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @Post(':id/click')
  click(@Param('id') id: string) {
    return this.promotions.track(id, 'click');
  }
}

/** Staff editor: create, pause, schedule and delete house banners. */
@Controller('admin/promotions')
@UseGuards(StaffGuard)
@UseInterceptors(AdminAuditInterceptor)
export class AdminPromotionsController {
  constructor(private readonly promotions: PromotionsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.promotions.listAll(user.id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: PromotionDto) {
    return this.promotions.create(user.id, dto);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: PromotionPatchDto) {
    return this.promotions.update(user.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.promotions.remove(user.id, id);
  }
}
