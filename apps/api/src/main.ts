import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { json, urlencoded } from 'express';
import { randomUUID } from 'node:crypto';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { hourInZone, inQuietWindow, parseQuietWindow } from './common/keep-warm';

/**
 * Browser origins allowed to call this API.
 *
 * This used to be `origin: true`, which reflected whatever Origin asked for
 * *and* set `credentials: true` — so any site could read authenticated
 * responses. Bearer tokens make that hard to exploit (a browser never attaches
 * them on its own), but there is no reason to hand out the permission.
 *
 * Callers with no Origin at all — the React Native app, curl, Telegram's
 * webhook, server-to-server jobs — are unaffected by this list.
 */
function allowedOrigins(): string[] {
  return [
    process.env.PUBLIC_APP_URL,
    // the Vercel deployments, and the Cloudflare Pages fallback still in service
    'https://syncourse-web.vercel.app',
    'https://syncourse.pages.dev',
    // local dev: Next on 3000, Expo web on 8081
    'http://localhost:3000',
    'http://localhost:8081',
    // escape hatch for extra hosts without a redeploy of this file
    ...(process.env.CORS_ORIGINS ?? '').split(','),
  ]
    .map((origin) => origin?.trim())
    .filter((origin): origin is string => Boolean(origin));
}

/** `syncourse-web-<hash>-<team>.vercel.app` — preview builds of the web app. */
const PREVIEW_ORIGIN = /^https:\/\/syncourse-web-[a-z0-9]+-[a-z0-9-]+\.vercel\.app$/;

/**
 * Refuse to boot production on the development fallbacks.
 *
 * JWT_SECRET signs access tokens, password-reset tokens and the media URLs.
 * The code falls back to a public literal so `npm run start:dev` works with
 * no .env — fine on a laptop, catastrophic on a public host, where anyone could
 * mint a token for any account. Fail closed instead of starting up forgeable.
 */
function assertProductionSecrets() {
  if (process.env.NODE_ENV !== 'production') return;
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET === 'dev-only-secret-change-me') {
    throw new Error('Refusing to start: set JWT_SECRET in production');
  }
}

async function bootstrap() {
  assertProductionSecrets();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  // Images are uploaded as base64 data URLs — the default 100kb body limit
  // rejected them with "request entity too large". 15mb covers photos/banners.
  //
  // These parsers run before the one Nest registers for `rawBody`, and
  // body-parser skips a request that is already parsed. Without the `verify`
  // hook below, `req.rawBody` stayed undefined and every signed Tikur Pay
  // webhook was rejected as invalid even though the HMAC was correct.
  app.use(
    json({
      limit: '15mb',
      verify: (req, _res, buf) => {
        (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
      },
    }),
  );
  app.use(urlencoded({ extended: true, limit: '15mb' }));
  app.setGlobalPrefix('api');
  app.enableCors({
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      callback(null, allowedOrigins().includes(origin) || PREVIEW_ORIGIN.test(origin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });
  // Every request gets an id, echoed back and included in error logs, so a
  // caller can quote one failing request instead of "it broke".
  app.use((req, res, next) => {
    const incoming = req.headers['x-request-id'];
    const id = typeof incoming === 'string' && incoming.trim() ? incoming.trim() : randomUUID();
    res.setHeader('x-request-id', id);
    next();
  });
  // Baseline headers for a JSON API. TLS is terminated at Vercel's edge, so
  // HSTS is safe to send from here. The CSP is deliberately directive-only
  // (`frame-ancestors`/`default-src`) because this app never returns HTML —
  // there is no inline script to allow.
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());
  // Vercel injects PORT and supervises the listener; API_PORT stays the local
  // default so `npm run start:dev` keeps working unchanged.
  const port = Number(process.env.PORT || process.env.API_PORT || 4000);
  await app.listen(port);
  // eslint-disable-next-line no-console
  console.log(`Syncourse API listening on http://localhost:${port}/api`);
  startKeepWarm();
}

/**
 * Free hosts spin a service down after a short idle window (Render: 15 minutes,
 * then about a minute to wake). A sleeping API cannot receive a Telegram
 * webhook and makes the first reader wait, so when KEEP_WARM_URL is set the
 * process pings its own public URL every four minutes. That request arrives as
 * inbound traffic, which is what resets the idle timer.
 *
 * On Render's free plan, hours are metered by wall-clock time the instance is
 * running. Pinging 24/7 therefore consumes the whole 750-hour allowance in a
 * 31-day month (744 h) and leaves no room for deploy overlap. `KEEP_WARM_QUIET_HOURS`
 * (e.g. `3-5`) silences this timer for a low-traffic stretch in
 * `KEEP_WARM_TZ`, so the instance can spin down and the month keeps a real
 * buffer. The external pingers must use the same window — see
 * `.github/workflows/keep-warm.yml` and the cron-job.org job.
 *
 * Deliberately tiny: one GET returning a few hundred bytes, ~360 a day, far
 * below any "service-initiated traffic" threshold. The timers are unref'd so a
 * CLI that imports the app still exits. Set KEEP_WARM_URL only on hosts that
 * sleep; do not set it on Vercel, where an interval would never fire.
 */
function startKeepWarm(): void {
  const url = (process.env.KEEP_WARM_URL || '').trim();
  if (!url) return;

  const quiet = parseQuietWindow(process.env.KEEP_WARM_QUIET_HOURS);
  const timeZone = (process.env.KEEP_WARM_TZ || 'Africa/Addis_Ababa').trim();
  let quietEnabled = Boolean(quiet);
  if (quiet) {
    try {
      // Fail at boot, loudly, rather than on every ping.
      hourInZone(new Date(), timeZone);
    } catch {
      // eslint-disable-next-line no-console
      console.warn(`keep-warm: unknown KEEP_WARM_TZ "${timeZone}" — quiet window disabled`);
      quietEnabled = false;
    }
  }
  // eslint-disable-next-line no-console
  console.log(
    quiet && quietEnabled
      ? `keep-warm every 4 min; quiet ${String(quiet.start).padStart(2, '0')}:00-${String(quiet.end).padStart(2, '0')}:00 ${timeZone}`
      : 'keep-warm every 4 min; no quiet window',
  );

  const ping = () => {
    if (quiet && quietEnabled && inQuietWindow(new Date(), quiet, timeZone)) return;
    fetch(url, { method: 'GET', signal: AbortSignal.timeout(20_000) })
      .then((res) => {
        if (!res.ok) {
          // eslint-disable-next-line no-console
          console.warn(`keep-warm ping returned ${res.status}`);
        }
      })
      .catch((err: unknown) => {
        // eslint-disable-next-line no-console
        console.warn(`keep-warm ping failed: ${(err as Error).message}`);
      });
  };

  // Let the container finish booting before the first ping.
  setTimeout(ping, 60_000).unref();
  setInterval(ping, 4 * 60 * 1000).unref();
}

bootstrap();
