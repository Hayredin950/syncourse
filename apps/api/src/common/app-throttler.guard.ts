import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate-limit keys that survive a shared proxy.
 *
 * With the default tracker every request behind the Pages/Render proxy shared
 * one bucket, so a single reader could exhaust the 300/min budget for everyone.
 * Signed-in requests are keyed by the session's user id — stable, not spoofable
 * and fair per account — while anonymous requests fall back to the address
 * Express derived after the one trusted proxy hop.
 *
 * The login route is public, so it stays per-IP here; account-level brute-force
 * protection is the lockout in `AuthService`.
 */
@Injectable()
export class AppThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const userId = req.user?.id as string | undefined;
    if (userId) return `user:${userId}`;
    const ip = (req.ip || req.socket?.remoteAddress || 'unknown') as string;
    return `ip:${ip}`;
  }
}
