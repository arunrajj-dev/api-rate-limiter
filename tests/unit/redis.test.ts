import { expect, it, vi } from 'vitest';
import { redisClient, redisOperation } from '../../src/redis.ts';

it('bounds the wait for an already-sent command and aborts queued work', async () => {
  const client = redisClient('redis://127.0.0.1:1');
  const run = vi.fn<(_: typeof client, signal: AbortSignal) => Promise<never>>(
    () => new Promise<never>(() => {}),
  );
  await expect(redisOperation(client, 10, run)).rejects.toMatchObject({
    name: 'RedisDeadlineError',
  });
  const signal = run.mock.calls[0][1];
  expect(signal.aborted).toBe(true);
});

it('preserves a Redis error received before the deadline', async () => {
  const client = redisClient('redis://127.0.0.1:1');
  const error = new Error('fixture command failure');
  await expect(
    redisOperation(client, 100, () => Promise.reject(error)),
  ).rejects.toBe(error);
});
