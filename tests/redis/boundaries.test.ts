import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { redisClient } from '../../src/redis.ts';

const client = redisClient(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
const lua = (name: string) =>
  readFileSync(new URL('../../lua/' + name + '.lua', import.meta.url), 'utf8');
const clock = lua('clock').replace(
  /local time = .*\nlocal now = .*\n/,
  'local now = tonumber(ARGV[4])\n',
);

beforeAll(async () => {
  const timer = setTimeout(() => {
    if (client.isOpen) client.destroy();
  }, 2500);
  try {
    await client.connect();
  } finally {
    clearTimeout(timer);
  }
});
afterAll(() => {
  if (client.isOpen) client.destroy();
});

function scenario(algorithm: string, limit = 2, window = 1000) {
  // Logical boundary checks isolate script decisions from real wall-clock expiration.
  const body = lua(algorithm).replace(
    "redis.call('PEXPIRE', key, reset)",
    "redis.call('PEXPIRE', key, window)",
  );
  const source = clock + '\n' + body;
  const key = 'ratelimit:clock-test:' + randomUUID();
  return (now: number) =>
    client.eval(source, {
      keys: [key],
      arguments: [String(limit), String(window), randomUUID(), String(now)],
    });
}

it('allows two full fixed-window bursts on either side of a Unix boundary', async () => {
  const decide = scenario('fixed-window');
  expect(await decide(1999)).toEqual([1, 2, 1, 0, 1]);
  expect(await decide(1999)).toEqual([1, 2, 0, 0, 1]);
  expect(await decide(1999)).toEqual([0, 2, 0, 1, 1]);
  expect(await decide(2000)).toEqual([1, 2, 1, 0, 1000]);
  expect(await decide(2000)).toEqual([1, 2, 0, 0, 1000]);
});
it('carries the previous count into the new window and estimates its decay', async () => {
  const decide = scenario('sliding-window-counter');
  await decide(1999);
  await decide(1999);
  expect(await decide(2000)).toEqual([0, 2, 0, 500, 1000]);
  expect(await decide(2499)).toEqual([0, 2, 0, 1, 501]);
  expect(await decide(2500)).toEqual([1, 2, 0, 0, 1500]);
});
it('retains multiple equal timestamps and expires at the exact exclusive cutoff', async () => {
  const decide = scenario('sliding-window-log');
  expect(await decide(1000)).toEqual([1, 2, 1, 0, 1000]);
  expect(await decide(1000)).toEqual([1, 2, 0, 0, 1000]);
  expect(await decide(1999)).toEqual([0, 2, 0, 1, 1]);
  expect(await decide(2000)).toEqual([1, 2, 1, 0, 1000]);
});
it('drains fractional backlog and admits at the first sufficient millisecond', async () => {
  const source = clock + '\n' + lua('bucket');
  const key = 'ratelimit:clock-test:' + randomUUID();
  const decide = (now: number) =>
    client.eval(source, {
      keys: [key],
      arguments: ['2000000', '500', '1000000', String(now)],
    });
  expect(await decide(1000)).toEqual([1, 2, 1, 0, 2000]);
  expect(await decide(1000)).toEqual([1, 2, 0, 0, 4000]);
  expect(await decide(2999)).toEqual([0, 2, 0, 1, 2001]);
  expect(await decide(3000)).toEqual([1, 2, 0, 0, 4000]);
});
