import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { json, urlencoded, type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { AppModule } from './app.module';
import { AllExceptionsFilter } from './common/all-exceptions.filter';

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

/**
 * Body limits are scoped to the route that actually needs the space.
 *
 * The API used to accept 15 MB of JSON on every route. Only `/api/images/upload`
 * carries base64 image bytes; an ordinary login, review or webhook body is a
 * few kilobytes. A global 15 MB ceiling let anyone make the single free Render
 * CPU parse 15 MB per request, which is both a memory cost and a cheap
 * denial-of-service lever. Admin authoring payloads get 2 MB for batch edits;
 * everything else gets 1 MB.
 */
const IMAGE_UPLOAD_PATH = /^\/api\/images\/upload\/?$/;
const ADMIN_PATH = /^\/api\/admin(?:\/|$)/;

function bodyLimitFor(req: Request): string {
  const path = (req.originalUrl || req.url || '').split('?')[0];
  if (IMAGE_UPLOAD_PATH.test(path)) return '15mb';
  if (ADMIN_PATH.test(path)) return '2mb';
  return '1mb';
}

async function bootstrap() {
  assertProductionSecrets();
  const app = await NestFactory.create(AppModule, { rawBody: true });
  // Render (and Cloudflare Pages in front of it) terminates the connection, so
  // the socket address is the proxy. Without this every reader shared one
  // throttler bucket and `req.ip` was the proxy, which broke both rate limiting
  // and the per-IP login limit. Trust exactly one hop, never a client-supplied
  // `X-Forwarded-For` chain of arbitrary length.
  const expressApp = app.getHttpAdapter().getInstance() as {
    set: (key: string, value: unknown) => void;
  };
  expressApp.set('trust proxy', 1);
  // These parsers run before the one Nest registers for `rawBody`, and
  // body-parser skips a request that is already parsed. Without the `verify`
  // hook below, `req.rawBody` stayed undefined and every signed Tikur Pay
  // webhook was rejected as invalid even though the HMAC was correct.
  const verify = (req: Request, _res: Response, buf: Buffer) => {
    (req as { rawBody?: Buffer }).rawBody = Buffer.from(buf);
  };
  const jsonFor = (limit: string) => json({ limit, verify });
  const urlencodedFor = (limit: string) => urlencoded({ extended: true, limit });
  const jsonParsers: Record<string, ReturnType<typeof jsonFor>> = {
    '15mb': jsonFor('15mb'),
    '2mb': jsonFor('2mb'),
    '1mb': jsonFor('1mb'),
  };
  const formParsers: Record<string, ReturnType<typeof urlencodedFor>> = {
    '15mb': urlencodedFor('15mb'),
    '2mb': urlencodedFor('2mb'),
    '1mb': urlencodedFor('1mb'),
  };
  app.use((req: Request, res: Response, next: NextFunction) => {
    const limit = bodyLimitFor(req);
    const parser = req.is('application/x-www-form-urlencoded')
      ? formParsers[limit]
      : jsonParsers[limit];
    parser(req, res, next);
  });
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
  // HSTS is safe to send from here. Apart from the opt-in Swagger page this
  // app never returns HTML, so the default CSP allows nothing.
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    // Swagger UI is the one HTML page this service serves, and it is only
    // mounted when SWAGGER_ENABLED is "true". Its bundled JS injects styles
    // and reads /api/docs-json, so the docs path gets a narrow self-only
    // policy; every other response keeps the no-HTML default.
    const isDocs = req.path === '/api/docs' || req.path.startsWith('/api/docs/');
    res.setHeader(
      'Content-Security-Policy',
      isDocs
        ? "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
        : "default-src 'none'; frame-ancestors 'none'",
    );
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
  // Interactive docs are opt-in per environment. Production leaves
  // SWAGGER_ENABLED unset, so /api/docs does not exist there; staging sets it
  // to "true" so the penetration tester gets a browsable route list with
  // request bodies and parameters. Registered last so the security headers
  // above (including the docs-specific CSP) wrap the HTML page too.
  if (process.env.SWAGGER_ENABLED === 'true') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Syncourse API — staging')
      .setDescription(
        'Authorized staging penetration-test target. Demo data only. ' +
          'Production does not serve this page. Some operations are public; ' +
          'the lock icon is applied globally so you can attach a Bearer token ' +
          'with the Authorize button and try authenticated routes too. ' +
          'Do not execute destructive admin writes (deletes, bans, broadcasts, ' +
          'pipeline jobs) — test the authorization boundary only.',
      )
      .setVersion('0.1.0')
      .addBearerAuth()
      .addSecurityRequirements('bearer')
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
      },
    });
    // eslint-disable-next-line no-console
    console.log('Swagger UI enabled at /api/docs');
  }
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
 * This used to pause for a nightly `KEEP_WARM_QUIET_HOURS` window to save the
 * free plan's 750-hour allowance. That saving cost readers the site: the API
 * was asleep exactly when people opened it (03:00–05:00 EAT) and a cold start
 * outlasted the browser's retries. Reliability wins; a paid instance (or an
 * allowance increase) is the right answer if the hour meter becomes tight.
 *
 * Deliberately tiny: one GET returning a few hundred bytes, ~360 a day, far
 * below any "service-initiated traffic" threshold. The timers are unref'd so a
 * CLI that imports the app still exits. Set KEEP_WARM_URL only on hosts that
 * sleep; do not set it on Vercel, where an interval would never fire.
 */
function startKeepWarm(): void {
  const url = (process.env.KEEP_WARM_URL || '').trim();
  if (!url) return;

  // eslint-disable-next-line no-console
  console.log('keep-warm every 4 min; the API stays awake around the clock');

  const ping = () => {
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
