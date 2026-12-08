import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { IS_PUBLIC_KEY } from './public.decorator';

/**
 * Defence in depth for `/admin` controllers.
 *
 * Every admin service method already calls `assertStaff`, but a new route that
 * forgets that call would be reachable by any signed-in reader. This guard
 * checks the same fact once at the controller boundary, so the default is
 * deny. `@Public()` routes (the cron endpoints that authenticate with a shared
 * secret instead of a session) are skipped, because they have their own check.
 */
@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest();
    const userId = request.user?.id as string | undefined;
    if (!userId) throw new UnauthorizedException();
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { isStaff: true },
    });
    if (!user?.isStaff) throw new ForbiddenException('Staff access required');
    return true;
  }
}
