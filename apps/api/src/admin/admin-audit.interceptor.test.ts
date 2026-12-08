import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { AdminAuditInterceptor } from './admin-audit.interceptor';

/**
 * The interceptor is the only thing standing between "a staff token from last
 * week" and a destructive write, and the only writer of the audit table. These
 * checks cover the three behaviours that must not regress: reads stay open,
 * stale writes are refused, and secrets never reach the log.
 */

const HOUR = 60 * 60 * 1000;

class FakeDb {
  sessions = new Map<string, Date>();
  rows: Array<Record<string, unknown>> = [];
  session = {
    findUnique: async ({ where }: { where: { id: string } }) => {
      const at = this.sessions.get(where.id);
      return at ? { createdAt: at } : null;
    },
  };
  adminAuditLog = {
    create: async ({ data }: { data: Record<string, unknown> }) => {
      this.rows.push(data);
      return data;
    },
  };
}

function context(method: string, body: unknown, user: { id: string; username: string; sessionId?: string } | undefined) {
  const req = {
    method,
    body,
    originalUrl: '/api/admin/courses?page=2',
    // A client-supplied first entry must be ignored; Express already resolved
    // `ip` against the trusted proxy hop.
    headers: { 'x-forwarded-for': '198.51.100.7, 10.0.0.1' },
    ip: '203.0.113.9',
    user,
  };
  const res = { statusCode: 201 };
  return {
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as never;
}

function handler(result: unknown = { id: 'course_1', updated: true }) {
  return { handle: () => of(result) };
}

/** `intercept` is async (it may reject before the handler runs). */
async function run(interceptor: AdminAuditInterceptor, ctx: never, result?: unknown) {
  return lastValueFrom(await interceptor.intercept(ctx, handler(result)));
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a read is never logged and never aged out', async () => {
  const db = new FakeDb();
  db.sessions.set('s1', new Date(Date.now() - 100 * HOUR));
  const interceptor = new AdminAuditInterceptor(db as never);
  await run(interceptor, context('GET', null, { id: 'u1', username: 'hayre', sessionId: 's1' }));
  await tick();
  assert.equal(db.rows.length, 0);
});

test('a write from a session older than twelve hours is refused', async () => {
  const db = new FakeDb();
  db.sessions.set('s1', new Date(Date.now() - 13 * HOUR));
  const interceptor = new AdminAuditInterceptor(db as never);
  await assert.rejects(
    () => run(interceptor, context('DELETE', null, { id: 'u1', username: 'hayre', sessionId: 's1' })),
    (error: unknown) => error instanceof ForbiddenException,
  );
  await tick();
  assert.equal(db.rows.length, 0, 'a refused write leaves no audit row');
});

test('a write without a session cannot be aged and is refused', async () => {
  const db = new FakeDb();
  const interceptor = new AdminAuditInterceptor(db as never);
  await assert.rejects(
    () => run(interceptor, context('POST', {}, { id: 'u1', username: 'hayre' })),
    (error: unknown) => error instanceof ForbiddenException,
  );
});

test('a recent write is logged with secrets redacted and the client ip', async () => {
  const db = new FakeDb();
  db.sessions.set('s1', new Date(Date.now() - HOUR));
  const interceptor = new AdminAuditInterceptor(db as never);
  await run(
    interceptor,
    context(
      'POST',
      {
        email: 'new@example.com',
        password: 'hunter2',
        accessToken: 'abc123',
        code: 'GIFT-CODE',
        nested: { secret: 'shh', title: 'Kept' },
      },
      { id: 'u1', username: 'hayre', sessionId: 's1' },
    ),
  );
  await tick();
  assert.equal(db.rows.length, 1);
  const row = db.rows[0];
  assert.equal(row.method, 'POST');
  assert.equal(row.path, '/api/admin/courses');
  assert.equal(row.actor, 'hayre');
  assert.equal(row.ip, '203.0.113.9');
  assert.equal(row.status, 201);
  const summary = String(row.summary);
  assert.ok(summary.includes('new@example.com'));
  assert.ok(summary.includes('Kept'));
  assert.ok(!summary.includes('hunter2'));
  assert.ok(!summary.includes('abc123'));
  assert.ok(!summary.includes('GIFT-CODE'));
  assert.ok(!summary.includes('shh'));
});
