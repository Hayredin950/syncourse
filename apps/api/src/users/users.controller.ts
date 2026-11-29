import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { UsersService } from './users.service';
import { CurrentUser } from '../common/current-user.decorator';
import { Public } from '../common/public.decorator';
import { AuthUser } from '../common/jwt-auth.guard';
import { IsArray, IsInt, IsOptional, IsString } from 'class-validator';

class UpdateProfileDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  username?: string;

  // `null` clears the choice ("Prefer not"), so it is deliberately allowed
  // through alongside a real value.
  @IsOptional()
  @IsString()
  gender?: string | null;

  @IsOptional()
  @IsString()
  avatarUrl?: string;

  /** 1–7; 0/null clears the year. */
  @IsOptional()
  @IsInt()
  yearOfStudy?: number | null;

  @IsOptional()
  @IsString()
  department?: string | null;

  @IsOptional()
  @IsString()
  university?: string | null;

  /** Topic slugs from onboarding, editable later so the shelves stay useful. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  interests?: string[];

  @IsOptional()
  settings?: Record<string, unknown>;

  @IsOptional()
  privacy?: Record<string, string>;
}

class CompleteOnboardingDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  interests?: string[];
}

class ChangePasswordDto {
  @IsOptional()
  @IsString()
  currentPassword?: string;

  @IsString()
  newPassword!: string;
}

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return this.users.profile(user.id);
  }

  /**
   * The public half of a profile, used by /u/<handle>.
   *
   * Every section is filtered by the owner's privacy switches before it leaves
   * the API; an off section is omitted, not returned empty. Nothing private
   * (email, plan, Telegram ids, sessions) is ever in this payload.
   */
  @Public()
  @Get('u/:username')
  publicProfile(@Param('username') username: string, @CurrentUser() user?: AuthUser) {
    return this.users.publicProfile(username, user?.id);
  }

  @Patch('me')
  update(@CurrentUser() user: AuthUser, @Body() dto: UpdateProfileDto) {
    return this.users.updateProfile(user.id, dto);
  }

  /** Finish or skip the welcome flow; safe to call more than once. */
  @Post('me/onboarding')
  onboarding(@CurrentUser() user: AuthUser, @Body() dto: CompleteOnboardingDto) {
    return this.users.completeOnboarding(user.id, Array.isArray(dto.interests) ? dto.interests : []);
  }

  @Get('me/stats')
  stats(@CurrentUser() user: AuthUser) {
    return this.users.stats(user.id);
  }

  @Post('me/unlink-google')
  unlinkGoogle(@CurrentUser() user: AuthUser) {
    return this.users.unlinkGoogle(user.id);
  }

  @Post('me/unlink-github')
  unlinkGithub(@CurrentUser() user: AuthUser) {
    return this.users.unlinkGithub(user.id);
  }

  @Post(':id/follow')
  toggleFollow(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.users.toggleFollow(user.id, id);
  }

  @Get('me/following')
  following(@CurrentUser() user: AuthUser) {
    return this.users.following(user.id);
  }

  @Post('me/change-password')
  changePassword(@CurrentUser() user: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.users.changePassword(user.id, user.sessionId, dto.currentPassword, dto.newPassword);
  }

  @Post('sessions/:id/terminate')
  terminate(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.users.terminateSession(user.id, id);
  }

  @Post('sessions/terminate-all')
  terminateAll(@CurrentUser() user: AuthUser) {
    return this.users.terminateAllSessions(user.id);
  }
}
