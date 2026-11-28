import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** The one editable contact card shown on the web, in the bot and in emails. */
export interface SupportSettingsInput {
  email?: string;
  telegram?: string | null;
  groupUrl?: string | null;
  phone?: string | null;
  whatsapp?: string | null;
  hours?: string | null;
  note?: string | null;
}

export interface CreateTicketInput {
  userId?: string | null;
  telegramId?: bigint | number | null;
  telegramUsername?: string | null;
  name?: string | null;
  contactEmail?: string | null;
  subject?: string | null;
  message: string;
  priority?: string;
  authorName?: string | null;
}

const DEFAULT_ID = 'default';

/**
 * Support data only — deliberately no Telegram dependency. The bot and the
 * admin console own delivery, which keeps this service injectable from both
 * without a module cycle.
 */
@Injectable()
export class SupportService {
  constructor(private readonly prisma: PrismaService) {}

  /** The contact card, created with sane defaults on first read. */
  async getSettings() {
    return this.prisma.supportSetting.upsert({
      where: { id: DEFAULT_ID },
      create: { id: DEFAULT_ID },
      update: {},
    });
  }

  /** Operator edit. Every surface reads this row, so the change is immediate. */
  async updateSettings(userId: string, dto: SupportSettingsInput) {
    const email = dto.email?.trim();
    if (email !== undefined && !email) {
      throw new BadRequestException('A support email is required');
    }
    await this.getSettings();
    return this.prisma.supportSetting.update({
      where: { id: DEFAULT_ID },
      data: {
        ...(email !== undefined ? { email } : {}),
        ...(dto.telegram !== undefined ? { telegram: cleanUrl(dto.telegram) } : {}),
        ...(dto.groupUrl !== undefined ? { groupUrl: cleanUrl(dto.groupUrl) } : {}),
        ...(dto.phone !== undefined ? { phone: cleanText(dto.phone) } : {}),
        ...(dto.whatsapp !== undefined ? { whatsapp: cleanText(dto.whatsapp) } : {}),
        ...(dto.hours !== undefined ? { hours: cleanText(dto.hours) } : {}),
        ...(dto.note !== undefined ? { note: cleanText(dto.note) } : {}),
        updatedById: userId,
      },
    });
  }

  /** Start a conversation and store its first message in one transaction. */
  async createTicket(input: CreateTicketInput) {
    const body = input.message?.trim();
    if (!body) throw new BadRequestException('Write a message first');
    const subject = input.subject?.trim() || firstLine(body);
    const ticket = await this.prisma.supportTicket.create({
      data: {
        userId: input.userId ?? null,
        telegramId:
          input.telegramId === null || input.telegramId === undefined
            ? null
            : BigInt(input.telegramId),
        telegramUsername: input.telegramUsername ?? null,
        name: input.name ?? null,
        contactEmail: input.contactEmail?.trim() || null,
        subject: subject.slice(0, 160),
        priority: input.priority === 'high' ? 'high' : 'normal',
        lastMessageAt: new Date(),
        messages: {
          create: {
            direction: 'user',
            body,
            authorName: input.authorName ?? input.name ?? input.telegramUsername ?? null,
          },
        },
      },
      include: { messages: true },
    });
    // A support request that nobody hears is not support. The alert goes
    // straight to the operator's Telegram, carrying the ticket id used by
    // `/reply <id> <text>` and by the admin inbox.
    await this.alertAdmins(ticket, body);
    return ticket;
  }

  /**
   * A signed-in web ticket. The account's linked Telegram is attached, so an
   * answer written in the admin inbox also lands in that chat.
   */
  async createTicketForUser(
    userId: string,
    input: Omit<CreateTicketInput, 'userId' | 'telegramId' | 'telegramUsername'>,
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { telegramId: true, telegramUsername: true },
    });
    return this.createTicket({
      ...input,
      userId,
      telegramId: user?.telegramId ?? null,
      telegramUsername: user?.telegramUsername ?? null,
    });
  }

  /** Append a follow-up from the person who opened the ticket. */
  async addUserMessage(ticketId: string, body: string, authorName?: string | null) {
    const text = body?.trim();
    if (!text) throw new BadRequestException('Write a message first');
    const ticket = await this.requireTicket(ticketId);
    const updated = await this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: {
        // A follow-up puts the ticket back in the operator's queue.
        status: 'open',
        lastMessageAt: new Date(),
        messages: { create: { direction: 'user', body: text, authorName: authorName ?? null } },
      },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    // The ticket reappears in the inbox, but an operator who is not watching
    // the console would never know. Ping them the same way a new ticket does.
    await this.alertAdmins(ticket, text, '🔔 <b>Support follow-up</b>');
    return updated;
  }

  /** Append the operator's answer and mark the ticket answered. */
  async addAdminReply(
    ticketId: string,
    userId: string | null,
    body: string,
    authorName?: string | null,
  ) {
    const text = body?.trim();
    if (!text) throw new BadRequestException('Write a reply first');
    await this.requireTicket(ticketId);
    return this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: {
        status: 'answered',
        repliedAt: new Date(),
        repliedById: userId,
        lastMessageAt: new Date(),
        messages: { create: { direction: 'admin', body: text, authorName: authorName ?? null } },
      },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
  }

  async setStatus(ticketId: string, status: 'open' | 'answered' | 'closed') {
    await this.requireTicket(ticketId);
    return this.prisma.supportTicket.update({
      where: { id: ticketId },
      data: { status },
    });
  }

  /**
   * The signed-in reader's own conversations, newest activity first.
   *
   * The inbox is staff-only, but a person still has to be able to read the
   * answer and write back. Returning the thread with every message means the
   * support page can render history without a second round trip per ticket.
   */
  async listTicketsForUser(userId: string) {
    const rows = await this.prisma.supportTicket.findMany({
      where: { userId },
      orderBy: { lastMessageAt: 'desc' },
      take: 20,
      include: {
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });
    return rows.map((t) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      createdAt: t.createdAt,
      lastMessageAt: t.lastMessageAt,
      messages: t.messages.map((m) => ({
        id: m.id,
        direction: m.direction,
        body: m.body,
        authorName: m.authorName,
        createdAt: m.createdAt,
      })),
    }));
  }

  /** One conversation, only if it belongs to this reader. */
  async getTicketForUser(userId: string, ticketId: string) {
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: ticketId, userId },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return {
      id: ticket.id,
      subject: ticket.subject,
      status: ticket.status,
      createdAt: ticket.createdAt,
      lastMessageAt: ticket.lastMessageAt,
      messages: ticket.messages,
    };
  }

  /** A follow-up from the reader who owns the ticket. */
  async addUserMessageForUser(userId: string, ticketId: string, body: string, authorName?: string | null) {
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: ticketId, userId },
      select: { id: true },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    const updated = await this.addUserMessage(ticketId, body, authorName ?? null);
    return { id: updated.id, status: updated.status, messages: updated.messages };
  }

  /** The newest live ticket for a Telegram user, if any. */
  async openTicketForTelegram(telegramId: bigint | number) {
    return this.prisma.supportTicket.findFirst({
      where: {
        telegramId: BigInt(telegramId),
        status: { in: ['open', 'answered'] },
      },
      orderBy: { lastMessageAt: 'desc' },
      include: { messages: { orderBy: { createdAt: 'asc' } } },
    });
  }

  /** Admin inbox: newest activity first, optionally filtered by status. */
  async listTickets(status?: string) {
    const where =
      status && ['open', 'answered', 'closed'].includes(status) ? { status } : {};
    const rows = await this.prisma.supportTicket.findMany({
      where,
      orderBy: { lastMessageAt: 'desc' },
      take: 200,
      include: {
        user: { select: { id: true, name: true, username: true, email: true, planType: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 },
        _count: { select: { messages: true } },
      },
    });
    return rows.map((t) => ({
      id: t.id,
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      createdAt: t.createdAt,
      lastMessageAt: t.lastMessageAt,
      telegramId: t.telegramId ? t.telegramId.toString() : null,
      telegramUsername: t.telegramUsername,
      name: t.name,
      contactEmail: t.contactEmail,
      user: t.user,
      messageCount: t._count.messages,
      lastMessage: t.messages[0]
        ? {
            direction: t.messages[0].direction,
            body: t.messages[0].body,
            createdAt: t.messages[0].createdAt,
          }
        : null,
    }));
  }

  async getTicket(ticketId: string) {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        user: { select: { id: true, name: true, username: true, email: true, planType: true } },
        messages: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return {
      ...ticket,
      telegramId: ticket.telegramId ? ticket.telegramId.toString() : null,
    };
  }

  async counts() {
    const [open, answered] = await Promise.all([
      this.prisma.supportTicket.count({ where: { status: 'open' } }),
      this.prisma.supportTicket.count({ where: { status: 'answered' } }),
    ]);
    return { open, answered };
  }

  private async requireTicket(ticketId: string) {
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        name: true,
        telegramId: true,
        telegramUsername: true,
        contactEmail: true,
        subject: true,
      },
    });
    if (!ticket) throw new NotFoundException('Ticket not found');
    return ticket;
  }

  /**
   * Deliver a new-ticket alert to the operator's Telegram. Uses the Bot API
   * directly instead of TelegramService so this service stays free of a module
   * cycle. A missing token or admin list is a no-op, never a failed request.
   */
  private async alertAdmins(
    ticket: {
      id: string;
      name: string | null;
      telegramId: bigint | null;
      telegramUsername: string | null;
      contactEmail: string | null;
      subject: string | null;
    },
    body: string,
    heading = '🆘 <b>New support ticket</b>',
  ): Promise<void> {
    const token = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
    const admins = (process.env.TELEGRAM_ADMIN_IDS ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^-?\d+$/.test(s));
    if (!token || !admins.length) return;

    const from =
      [
        ticket.name,
        ticket.telegramUsername ? `@${ticket.telegramUsername}` : null,
        ticket.telegramId ? `id ${ticket.telegramId.toString()}` : null,
        ticket.contactEmail,
      ]
        .filter(Boolean)
        .join(' · ') || 'Unknown sender';

    const text = [
      heading,
      `#<code>${ticket.id}</code>`,
      `<b>From:</b> ${escapeHtml(from)}`,
      `<b>Subject:</b> ${escapeHtml(ticket.subject ?? 'Support request')}`,
      '',
      escapeHtml(body.slice(0, 1500)),
      '',
      `Reply here: <code>/reply ${ticket.id} your answer</code>`,
      'Or open Admin → Support to see the whole thread.',
    ].join('\n');

    await Promise.allSettled(
      admins.map((chatId) =>
        fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            disable_web_page_preview: true,
          }),
        }).catch(() => undefined),
      ),
    );
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function cleanText(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/** Accept `@name`, `t.me/name` and full URLs; store a clickable absolute URL. */
function cleanUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^t\.me\//i.test(trimmed)) return `https://${trimmed}`;
  if (/^@[\w\d_]{3,}$/.test(trimmed)) return `https://t.me/${trimmed.slice(1)}`;
  return trimmed;
}

function firstLine(text: string): string {
  return text.split('\n').map((l) => l.trim()).find(Boolean)?.slice(0, 160) ?? 'Support request';
}
