import { BadRequestException, Body, Controller, Get, Post } from '@nestjs/common';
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

/**
 * The public half of support: the contact card every surface renders, and a
 * form that opens a ticket. Reading settings and writing a ticket are public;
 * the inbox and the editor live behind the staff guard in AdminController.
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
}
