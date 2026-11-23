import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const PLACEMENTS = ['home', 'browse', 'resources', 'my-learning'] as const;
const KINDS = ['promo', 'ad'] as const;

export interface PromotionInput {
  kind?: string;
  title: string;
  body?: string;
  imageUrl?: string;
  linkUrl?: string;
  ctaLabel?: string;
  placement?: string;
  active?: boolean;
  startsAt?: string | null;
  endsAt?: string | null;
  frequencyHours?: number;
}

function normalizeKind(kind?: string): string {
  return KINDS.includes(kind as (typeof KINDS)[number]) ? (kind as string) : 'promo';
}

function normalizePlacement(placement?: string): string {
  return PLACEMENTS.includes(placement as (typeof PLACEMENTS)[number])
    ? (placement as string)
    : 'home';
}

function dateOrNull(value?: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * House promotions and in-house ad slots.
 *
 * There is no third-party ad network: every row points at something Syncourse
 * itself owns, so the site never pays for an impression and never leaks a
 * reader's page to an advertiser. Copy is operator-written and follows the same
 * honesty rule as the rest of the product (no speed or earnings claims).
 */
@Injectable()
export class PromotionsService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertStaff(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isStaff: true },
    });
    if (!user?.isStaff) throw new ForbiddenException('Staff access required');
  }

  /** Active rows for one slot, already filtered by their schedule window. */
  async listPublic(placement = 'home') {
    const now = new Date();
    return this.prisma.promotion.findMany({
      where: {
        active: true,
        placement: normalizePlacement(placement),
        AND: [
          { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
          { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
        ],
      },
      orderBy: { createdAt: 'desc' },
      take: 6,
    });
  }

  async listAll(userId: string) {
    await this.assertStaff(userId);
    return this.prisma.promotion.findMany({ orderBy: { createdAt: 'desc' }, take: 200 });
  }

  async create(userId: string, input: PromotionInput) {
    await this.assertStaff(userId);
    const title = input.title?.trim();
    if (!title) throw new BadRequestException('A title is required');
    return this.prisma.promotion.create({
      data: {
        kind: normalizeKind(input.kind),
        title,
        body: input.body?.trim() || null,
        imageUrl: input.imageUrl?.trim() || null,
        linkUrl: input.linkUrl?.trim() || null,
        ctaLabel: input.ctaLabel?.trim() || null,
        placement: normalizePlacement(input.placement),
        active: input.active !== false,
        startsAt: dateOrNull(input.startsAt),
        endsAt: dateOrNull(input.endsAt),
        frequencyHours: Math.min(Math.max(Number(input.frequencyHours) || 0, 0), 24 * 30),
      },
    });
  }

  async update(userId: string, id: string, input: Partial<PromotionInput>) {
    await this.assertStaff(userId);
    const existing = await this.prisma.promotion.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Promotion not found');
    return this.prisma.promotion.update({
      where: { id },
      data: {
        ...(input.kind !== undefined ? { kind: normalizeKind(input.kind) } : {}),
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.body !== undefined ? { body: input.body?.trim() || null } : {}),
        ...(input.imageUrl !== undefined ? { imageUrl: input.imageUrl?.trim() || null } : {}),
        ...(input.linkUrl !== undefined ? { linkUrl: input.linkUrl?.trim() || null } : {}),
        ...(input.ctaLabel !== undefined ? { ctaLabel: input.ctaLabel?.trim() || null } : {}),
        ...(input.placement !== undefined ? { placement: normalizePlacement(input.placement) } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.startsAt !== undefined ? { startsAt: dateOrNull(input.startsAt) } : {}),
        ...(input.endsAt !== undefined ? { endsAt: dateOrNull(input.endsAt) } : {}),
        ...(input.frequencyHours !== undefined
          ? { frequencyHours: Math.min(Math.max(Number(input.frequencyHours) || 0, 0), 24 * 30) }
          : {}),
      },
    });
  }

  async remove(userId: string, id: string) {
    await this.assertStaff(userId);
    const deleted = await this.prisma.promotion.deleteMany({ where: { id } });
    if (deleted.count === 0) throw new NotFoundException('Promotion not found');
    return { deleted: true };
  }

  /** Best-effort counter; a promotion id that no longer exists is a no-op. */
  async track(id: string, kind: 'view' | 'click') {
    const field = kind === 'click' ? 'clicks' : 'views';
    await this.prisma.promotion.updateMany({
      where: { id },
      data: { [field]: { increment: 1 } },
    });
    return { ok: true };
  }
}
