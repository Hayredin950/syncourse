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
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { Public } from '../common/public.decorator';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { AdminAuditInterceptor } from '../admin/admin-audit.interceptor';
import { StaffGuard } from '../common/staff.guard';
import { UpdatesService } from './updates.service';

class ReleaseNoteDto {
  @IsString()
  @MaxLength(40)
  version: string;

  @IsString()
  @MaxLength(160)
  title: string;

  @IsString()
  @MaxLength(20000)
  body: string;

  @IsOptional()
  @IsBoolean()
  published?: boolean;

  @IsOptional()
  @IsString()
  publishedAt?: string;
}

class ReleaseNotePatchDto {
  @IsOptional()
  @IsString()
  @MaxLength(40)
  version?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20000)
  body?: string;

  @IsOptional()
  @IsBoolean()
  published?: boolean;

  @IsOptional()
  @IsString()
  publishedAt?: string;
}

/** The public "What's new" feed; no account needed. */
@Controller('updates')
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Public()
  @Get()
  list(@Query('limit') limit?: string) {
    const n = Number(limit);
    return this.updates.list(Number.isFinite(n) && n > 0 ? n : 20);
  }
}

/** Staff editor for release notes. */
@Controller('admin/updates')
@UseGuards(StaffGuard)
@UseInterceptors(AdminAuditInterceptor)
export class AdminUpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.updates.listAll(user.id);
  }

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: ReleaseNoteDto) {
    return this.updates.create(user.id, dto);
  }

  @Patch(':id')
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() dto: ReleaseNotePatchDto) {
    return this.updates.update(user.id, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: AuthUser, @Param('id') id: string) {
    return this.updates.remove(user.id, id);
  }
}
