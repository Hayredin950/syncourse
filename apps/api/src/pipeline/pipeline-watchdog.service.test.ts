import test from 'node:test';
import assert from 'node:assert/strict';
import { PipelineWatchdogService } from './pipeline-watchdog.service';

/**
 * The watchdog is the answer to "GitHub's cron ran hours late and nobody
 * noticed". These tests pin the two decisions that matter: which shard to
 * dispatch, and that an empty queue dispatches nothing.
 */
function harness(counts: number[]) {
  let call = 0;
  const prisma = {
    telegramCourseLink: {
      count: async () => counts[call++] ?? 0,
    },
    resourceMedia: {
      count: async () => counts[call++] ?? 0,
    },
  };
  const dispatched: string[] = [];
  const pipeline = {
    dispatchLargeGuard: (_reason: string, shard: 'bot' | 'user') => {
      dispatched.push(`large:${shard}`);
      return true;
    },
    dispatchIndexLarge: () => {
      dispatched.push('index');
      return true;
    },
  };
  const watchdog = new PipelineWatchdogService(
    prisma as never,
    pipeline as never,
  );
  return { watchdog, dispatched };
}

test('dispatches the bot shard when 19–1900 MB work is pending', async () => {
  const { watchdog, dispatched } = harness([65, 0, 0, 0, 0]);
  await watchdog.tick();
  assert.deepEqual(dispatched, ['large:bot']);
});

test('prefers the dedicated user shard above 1900 MB', async () => {
  const { watchdog, dispatched } = harness([3, 0, 2, 1, 0]);
  await watchdog.tick();
  assert.deepEqual(dispatched, ['large:user']);
});

test('dispatches the search index only after a clean scan', async () => {
  const { watchdog, dispatched } = harness([0, 0, 0, 0, 7]);
  await watchdog.tick();
  assert.deepEqual(dispatched, ['index']);
});

test('does nothing when every queue is empty', async () => {
  const { watchdog, dispatched } = harness([0, 0, 0, 0, 0]);
  await watchdog.tick();
  assert.deepEqual(dispatched, []);
});

test('one failure does not crash the timer', async () => {
  const prisma = {
    telegramCourseLink: {
      count: async () => {
        throw new Error('database down');
      },
    },
    resourceMedia: { count: async () => 0 },
  };
  const watchdog = new PipelineWatchdogService(prisma as never, {} as never);
  await assert.doesNotReject(() => watchdog.tick());
});
