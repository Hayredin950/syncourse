import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { tap } from 'rxjs/operators';
import type { AuthUser } from '../common/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Who changed what, and from where.
 *
 * The console has dozens of mutating routes across one controller, so writing a
 * log line inside each service method would drift the moment a new method was
 * added. This interceptor sits in front of the whole controller instead: every
 * non-GET request leaves one row, including the redacted payload that was sent.
 *
 * It also enforces a recent login for writes. A staff token lives for days, and
 * a stolen laptop should not keep the ability to delete courses for a week.
 * Reads stay open so a long editing session is not interrupted; any write after
 * twelve hours asks the operator to sign in again, which mints a fresh session.
 */
const MUTATING = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);
const RECENT_LOGIN_HOURS = 12;

/** Never store passwords, tokens, cookies or gift codes in a log table. */
const SECRET_KEY = /pass|secret|token|authorization|cookie|^code$/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4) return '…';
  if (Array.isArray(value)) return value.slice(0, 40).map((entry) => redact(entry, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEY.test(key) ? '***' : redact(entry, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string') {
    // A thumbnail arrives as a data URL; keeping the first characters shows it
    // was an image without turning the audit table into an image store.
    return value.length > 240 ? `${value.slice(0, 240)}…` : value;
  }
  return value;
}

function json(value: unknown, max: number): string | null {
  try {
    const text = JSON.stringify(value);
    if (!text || text === '{}') return null;
    return text.length > max ? `${text.slice(0, max)}…` : text;
  } catch {
    return null;
  }
}

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  async intercept(context: ExecutionContext, next: CallHandler) {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: AuthUser }>();
    const res = http.getResponse<Response>();
    const method = req.method.toUpperCase();
    if (!MUTATING.has(method)) return next.handle();

    const user = req.user;
    // Public scheduler routes (the shared-secret QR scan) have no user. The
    // JWT guard already rejected every protected route before we get here, so
    // "no user" means "this route opted out of auth", not "auth was skipped".
    if (!user) return next.handle();
    if (user.sessionId) {
      const session = await this.prisma.session.findUnique({
        where: { id: user.sessionId },
        select: { createdAt: true },
      });
      const ageHours = session ? (Date.now() - session.createdAt.getTime()) / 3_600_000 : Infinity;
      if (ageHours > RECENT_LOGIN_HOURS) {
        throw new ForbiddenException(
          'This session is older than 12 hours. Sign in again to make changes.',
        );
      }
    } else {
      // A token without a session id cannot be aged, so it cannot authorise a
      // write. That is also what makes "sign out everywhere" real.
      throw new ForbiddenException('Sign in again to make changes.');
    }

    const path = (req.originalUrl || req.url || '').split('?')[0];
    const body = json(redact(req.body), 4000);
    // Use the address Express derived after the one trusted proxy hop. Parsing
    // the first `X-Forwarded-For` entry by hand trusts a value the caller can
    // set, so an audit row could name any address the actor chose.
    const ip = req.ip || req.socket?.remoteAddress || null;

    return next.handle().pipe(
      tap({
        next: (result) => {
          void this.prisma.adminAuditLog
            .create({
              data: {
                userId: user?.id ?? null,
                actor: user?.username || user?.email || user?.id || null,
                method,
                path,
                status: res.statusCode || 200,
                ip,
                summary: body,
                // Keep the shape of the response, not a whole snapshot. Undo
                // still lives in the browser; this line only says what a write
                // produced.
                result: json(redact(result), 700),
              },
            })
            .catch(() => undefined);
        },
        error: (error: { status?: number; message?: string }) => {
          void this.prisma.adminAuditLog
            .create({
              data: {
                userId: user?.id ?? null,
                actor: user?.username || user?.email || user?.id || null,
                method,
                path,
                status: error?.status && error.status >= 400 ? error.status : 500,
                ip,
                summary: body,
                result: error?.message ? error.message.slice(0, 700) : null,
              },
            })
            .catch(() => undefined);
        },
      }),
    );
  }
}
