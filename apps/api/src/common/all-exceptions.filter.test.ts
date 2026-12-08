import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException, HttpStatus } from '@nestjs/common';
import { AllExceptionsFilter } from './all-exceptions.filter';

/**
 * Middleware errors (body-parser) are plain objects with a `status`, not
 * `HttpException`. They used to reach the client as 500, which made an
 * oversized body look like a server fault. These tests pin the mapping.
 */
function run(exception: unknown) {
  let status = 0;
  let payload: Record<string, unknown> = {};
  const res = {
    headersSent: false,
    getHeader: () => undefined,
    setHeader: () => undefined,
    status(code: number) {
      status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      payload = body;
      return this;
    },
  };
  const req = { method: 'POST', originalUrl: '/api/auth/login', headers: {} };
  const host = {
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
  };
  new AllExceptionsFilter().catch(exception, host as never);
  return { status, payload };
}

test('an oversized body keeps its 413 instead of becoming a 500', () => {
  const { status, payload } = run(Object.assign(new Error('too large'), { status: 413 }));
  assert.equal(status, HttpStatus.PAYLOAD_TOO_LARGE);
  assert.equal(payload.message, 'Request body too large');
});

test('malformed JSON keeps its 400', () => {
  const { status } = run(Object.assign(new SyntaxError('bad json'), { status: 400 }));
  assert.equal(status, HttpStatus.BAD_REQUEST);
});

test('an unknown error is still a generic 500 with no internal text', () => {
  const { status, payload } = run(new Error('database password is hunter2'));
  assert.equal(status, HttpStatus.INTERNAL_SERVER_ERROR);
  assert.equal(payload.message, 'Internal server error');
});

test('an HttpException keeps its own status and message', () => {
  const { status, payload } = run(new HttpException('nope', HttpStatus.FORBIDDEN));
  assert.equal(status, HttpStatus.FORBIDDEN);
  assert.equal(payload.message, 'nope');
});
