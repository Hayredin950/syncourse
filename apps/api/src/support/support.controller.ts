import { BadRequestException, Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { SupportService } from './support.service';
import { Public } from '../common/public.decorator';
import { CurrentUser } from '../common/current-user.decorator';
import { AuthUser } from '../common/jwt-auth.guard';

class CreateSupportTicketDto {
  @IsString()
  @MinLength(4)
  @MaxLength(4000)
  message: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsEmail()
  email?: string;
}

class ReplySupportTicketDto {
  @IsString()
  @MinLength(2)
  @MaxLength(4000)
  message: string;
}

/**
 * The public half of support: the contact card every surface renders, and a
 * form that opens a ticket. Reading settings and writing a ticket are public;
 * the inbox and the editor live behind the staff guard in AdminController.
 *
 * Five tickets a minute per IP is generous for a person with a problem and
 * stingy for a script filling the inbox.
 */
@Controller('support')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Public()
  @Get('settings')
  async settings() {
    const s = await this.support.getSettings();
    return {
      email: s.email,
      telegram: s.telegram,
      groupUrl: s.groupUrl,
      phone: s.phone,
      whatsapp: s.whatsapp,
      hours: s.hours,
      note: s.note,
    };
  }

  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('tickets')
  async create(@Body() dto: CreateSupportTicketDto, @CurrentUser() user?: AuthUser) {
    const contactEmail = dto.email?.trim() || user?.email || null;
    if (!contactEmail) {
      throw new BadRequestException(
        'Add an email address, or sign in, so we can send you the answer.',
      );
    }
    const ticket = user
      ? await this.support.createTicketForUser(user.id, {
          name: dto.name?.trim() || user.username || null,
          contactEmail,
          subject: dto.subject,
          message: dto.message,
        })
      : await this.support.createTicket({
          name: dto.name?.trim() || null,
          contactEmail,
          subject: dto.subject,
          message: dto.message,
        });
    return { id: ticket.id, status: ticket.status };
  }

  // --- The reader's own conversations ---------------------------------------

  @Get('tickets')
  listMine(@CurrentUser() user: AuthUser) {
    return this.support.listTicketsForUser(user.id);
  }

  @Get('tickets/:id')
  getMine(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.support.getTicketForUser(user.id, id);
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('tickets/:id/messages')
  reply(
    @Param('id') id: string,
    @Body() dto: ReplySupportTicketDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.support.addUserMessageForUser(user.id, id, dto.message, user.username);
  }
}
