import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export interface ReleaseNoteInput {
  version: string;
  title: string;
  body: string;
  published?: boolean;
  publishedAt?: string | Date;
}

/**
 * Release notes are public reading. Writing them is staff-only, and every write
 * also leaves an AdminAuditLog row through the shared interceptor.
 */
@Injectable()
export class UpdatesService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertStaff(userId: string): Promise<void> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isStaff: true },
    });
    if (!user?.isStaff) throw new ForbiddenException('Staff access required');
  }

  /** Public feed, newest first. */
  async list(limit = 20) {
    const rows = await this.prisma.releaseNote.findMany({
      where: { published: true },
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
      take: Math.min(Math.max(limit, 1), 50),
    });
    return {
      latest: rows[0]
        ? { id: rows[0].id, version: rows[0].version, title: rows[0].title, publishedAt: rows[0].publishedAt }
        : null,
      updates: rows,
    };
  }

  async listAll(userId: string) {
    await this.assertStaff(userId);
    return this.prisma.releaseNote.findMany({
      orderBy: [{ publishedAt: 'desc' }, { createdAt: 'desc' }],
      take: 200,
    });
  }

  async create(userId: string, input: ReleaseNoteInput) {
    await this.assertStaff(userId);
    const version = input.version?.trim();
    const title = input.title?.trim();
    const body = input.body?.trim();
    if (!version || !title || !body) {
      throw new BadRequestException('version, title and body are required');
    }
    return this.prisma.releaseNote.create({
      data: {
        version,
        title,
        body,
        published: input.published !== false,
        publishedAt: input.publishedAt ? new Date(input.publishedAt) : new Date(),
      },
    });
  }

  async update(userId: string, id: string, input: Partial<ReleaseNoteInput>) {
    await this.assertStaff(userId);
    const existing = await this.prisma.releaseNote.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Release note not found');
    return this.prisma.releaseNote.update({
      where: { id },
      data: {
        ...(input.version !== undefined ? { version: input.version.trim() } : {}),
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.body !== undefined ? { body: input.body.trim() } : {}),
        ...(input.published !== undefined ? { published: input.published } : {}),
        ...(input.publishedAt ? { publishedAt: new Date(input.publishedAt) } : {}),
      },
    });
  }

  async remove(userId: string, id: string) {
    await this.assertStaff(userId);
    const deleted = await this.prisma.releaseNote.deleteMany({ where: { id } });
    if (deleted.count === 0) throw new NotFoundException('Release note not found');
    return { deleted: true };
  }
}
