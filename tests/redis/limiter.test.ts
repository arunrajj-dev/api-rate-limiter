import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.ts';
import { parseConfig } from '../../src/config.ts';
import { RateLimiter } from '../../src/limiter.ts';
import { redisClient } from '../../src/redis.ts';

const config = parseConfig({
  ...process.env,
  NODE_ENV: 'test',
  REQUEST_LOGS: '0',
  LIMIT_NAMESPACE: 'test-' + randomUUID(),
  REDIS_TIMEOUT_MS: '2000',
});
const clients = [redisClient(config.REDIS_URL), redisClient(config.REDIS_URL)];
const [first, second] = clients.map(
  (client) => new RateLimiter(client, config.LIMIT_NAMESPACE, 2000),
);
const apps = clients.map((client) => createApp(config, client));
const identity = (id = randomUUID()) => ({ kind: 'user' as const, id });
const token = {
  algorithm: 'token-bucket',
  policy: { capacity: 10, cost: 1, refillTokensPerSecond: 0.001 },
} as const;

beforeAll(async () => {
  const timer = setTimeout(
    () =>
      clients.forEach((client) => {
        if (client.isOpen) client.destroy();
      }),
    2500,
  );
  try {
    await Promise.all(clients.map((client) => client.connect()));
  } finally {
    clearTimeout(timer);
  }
});
afterAll(async () => {
  try {
    if (clients[0].isReady) {
      for await (const keys of clients[0].scanIterator({
        MATCH: 'ratelimit:v1:' + config.LIMIT_NAMESPACE + ':*',
      })) {
        if (keys.length) await clients[0].unlink(keys);
      }
    }
  } finally {
    clients.forEach((client) => {
      if (client.isOpen) client.destroy();
    });
  }
});

it('admits exactly 10 of 100 concurrent requests across two clients with no double spending', async () => {
  const id = identity();
  const policies = [
    first.prepare('concurrent', token),
    second.prepare('concurrent', token),
  ];
  await clients[0].hSet(policies[0].keyFor(id), {
    used: 0,
    at: Date.now() + 60_000,
  });
  const decisions = await Promise.all(
    Array.from({ length: 100 }, (_, i) => policies[i % 2].decide(id)),
  );
  expect(decisions.filter((d) => d.allowed)).toHaveLength(10);
  expect(decisions.filter((d) => !d.allowed)).toHaveLength(90);
  expect(await clients[0].hGet(policies[0].keyFor(id), 'used')).toBe(
    '10000000',
  );
});
it('shares a fixed quota across two HTTP listeners and ignores spoofed forwarded IPs', async () => {
  const responses = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      request(apps[i % 2])
        .get('/api/sliding-window-log-test')
        .set('x-forwarded-for', '192.0.2.' + (i + 1)),
    ),
  );
  expect(responses.filter((res) => res.status === 200)).toHaveLength(10);
  expect(responses.filter((res) => res.status === 429)).toHaveLength(30);
  const denied = responses.find((res) => res.status === 429)!;
  expect(denied.body.error.code).toBe('RATE_LIMIT_EXCEEDED');
  expect(Number(denied.headers['retry-after'])).toBe(
    denied.body.retryAfterSeconds,
  );
  expect(denied.body.retryAfterSeconds).toBeGreaterThan(0);
});
it('keeps different concurrently active identities isolated', async () => {
  const policy = first.prepare('isolation', token);
  const ids = [identity(), identity()];
  const decisions = await Promise.all(
    Array.from({ length: 30 }, (_, i) => policy.decide(ids[i % 2])),
  );
  expect(decisions.filter((d) => d.allowed)).toHaveLength(20);
});
it.each([
  ['demo-free', '10'],
  ['demo-pro', '50'],
  ['demo-enterprise', '200'],
])('selects the backend tier for %s', async (key, limit) => {
  const res = await request(apps[0])
    .get('/api/premium/data')
    .set('x-api-key', key)
    .set('tier', 'ignored')
    .expect(200);
  expect(res.headers['x-ratelimit-limit']).toBe(limit);
  expect(res.headers['x-ratelimit-remaining']).toBe(String(Number(limit) - 1));
});
it('isolates fixture users', async () => {
  const profile = (name: string) =>
    request(apps[0])
      .get('/api/users/profile')
      .set('authorization', 'Bearer demo-' + name);
  expect((await profile('alice')).headers['x-ratelimit-remaining']).toBe('9');
  expect((await profile('alice')).headers['x-ratelimit-remaining']).toBe('8');
  expect((await profile('bob')).headers['x-ratelimit-remaining']).toBe('9');
});
it('applies a separate endpoint quota', async () => {
  const res = await request(apps[0]).get('/api/burst-test').expect(200);
  expect(res.headers['x-ratelimit-remaining']).toBe('9');
});
it('loads scripts after cache flush', async () => {
  const rule = first.prepare('cache', token);
  expect((await rule.decide(identity())).allowed).toBe(true);
  await clients[0].sendCommand(['SCRIPT', 'FLUSH']);
  expect((await rule.decide(identity())).allowed).toBe(true);
});
it('handles weighted cost and persists no extra usage on rejection', async () => {
  const id = identity();
  const weighted = first.prepare('weighted', {
    algorithm: 'leaky-bucket',
    policy: { capacity: 5, cost: 2, drainPerSecond: 0.001 },
  });
  expect((await weighted.decide(id)).remaining).toBe(3);
  expect((await weighted.decide(id)).allowed).toBe(true);
  const denied = await weighted.decide(id);
  expect(denied.allowed).toBe(false);
  expect(denied.retryAfterMs).toBeGreaterThan(990_000);
  expect(await clients[0].pTTL(weighted.keyFor(id))).toBeGreaterThan(0);
});
it('uses the full capacity after long idle and caps refill', async () => {
  const id = identity();
  const rule = first.prepare('idle', token);
  await clients[0].hSet(rule.keyFor(id), { used: 10_000_000, at: 1 });
  expect(await rule.decide(id)).toMatchObject({ allowed: true, remaining: 9 });
});
it('does not manufacture tokens when the Redis clock moves backwards', async () => {
  const id = identity();
  const rule = first.prepare('skew', token);
  const future = Date.now() + 20_000;
  await clients[0].hSet(rule.keyFor(id), { used: 10_000_000, at: future });
  expect(await rule.decide(id)).toMatchObject({ allowed: false, remaining: 0 });
  expect(await clients[0].hGet(rule.keyFor(id), 'at')).toBe(String(future));
});
it('reconstructs a fractional refill from authoritative state', async () => {
  const id = identity();
  const rule = first.prepare('partial', {
    algorithm: 'token-bucket',
    policy: { capacity: 2, cost: 1, refillTokensPerSecond: 0.5 },
  });
  const [seconds, micros] = (await clients[0].sendCommand([
    'TIME',
  ])) as string[];
  const now = Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
  await clients[0].hSet(rule.keyFor(id), { used: 2_000_000, at: now - 1000 });
  const decision = await rule.decide(id);
  expect(decision.allowed).toBe(false);
  expect(decision.retryAfterMs).toBeGreaterThan(800);
  expect(decision.retryAfterMs).toBeLessThanOrEqual(1000);
});
it.each([
  'fixed-window',
  'sliding-window-counter',
  'sliding-window-log',
] as const)('%s admits within quota and uses TTL', async (algorithm) => {
  const id = identity();
  const rule = first.prepare(algorithm, {
    algorithm,
    policy: { limit: 2, windowMs: 86_400_000 },
  });
  expect(await rule.decide(id)).toMatchObject({ allowed: true, remaining: 1 });
  expect(await rule.decide(id)).toMatchObject({ allowed: true, remaining: 0 });
  expect(await rule.decide(id)).toMatchObject({ allowed: false, remaining: 0 });
  expect(await clients[0].pTTL(rule.keyFor(id))).toBeGreaterThan(0);
});
it('purges expired rolling-window entries but preserves same-score members', async () => {
  const id = identity();
  const rule = first.prepare('same-score', {
    algorithm: 'sliding-window-log',
    policy: { windowMs: 60_000, limit: 3 },
  });
  const key = rule.keyFor(id);
  const [seconds] = (await clients[0].sendCommand(['TIME'])) as string[];
  const score = Number(seconds) * 1000;
  await clients[0].zAdd(key, [
    { score: score - 61_000, value: 'old' },
    { score, value: 'same-a' },
    { score, value: 'same-b' },
  ]);
  expect((await rule.decide(id)).allowed).toBe(true);
  expect((await rule.decide(id)).allowed).toBe(false);
  expect(await clients[0].zCard(key)).toBe(3);
  expect(await clients[0].zScore(key, 'old')).toBeNull();
});

it('isolates independently verified keys in the same tier', async () => {
  const premium = (credential: string) =>
    request(apps[0]).get('/api/premium/data').set('x-api-key', credential);
  expect((await premium('demo-free')).headers['x-ratelimit-policy']).toBe(
    'premium-free',
  );
  const separate = await premium('demo-free-alt').expect(200);
  expect(separate.headers['x-ratelimit-remaining']).toBe('9');
});
it('isolates two client IPs behind a configured trusted proxy', async () => {
  const app = createApp(
    { ...config, TRUSTED_PROXIES: '127.0.0.1,::1' },
    clients[0],
  );
  const hit = (address: string) =>
    request(app).get('/api/leaky-bucket-test').set('x-forwarded-for', address);
  expect((await hit('192.0.2.1')).headers['x-ratelimit-remaining']).toBe('8');
  expect((await hit('192.0.2.1')).headers['x-ratelimit-remaining']).toBe('6');
  expect((await hit('192.0.2.2')).headers['x-ratelimit-remaining']).toBe('8');
});
it('expires full buckets after their idle recovery period', async () => {
  const id = identity();
  const rule = first.prepare('expiry', {
    algorithm: 'token-bucket',
    policy: { capacity: 1, cost: 1, refillTokensPerSecond: 20 },
  });
  expect((await rule.decide(id)).allowed).toBe(true);
  await expect
    .poll(() => clients[0].exists(rule.keyFor(id)), {
      timeout: 1000,
      interval: 10,
    })
    .toBe(0);
  expect((await rule.decide(id)).allowed).toBe(true);
});
it('resets only the caller IP for an allow-listed demonstration policy', async () => {
  const agent = request(apps[0]);
  await agent.get('/api/burst-test').expect(200);
  await agent
    .post('/api/dev/reset-limit')
    .set('X-Forwarded-For', '192.0.2.2')
    .send({ policy: 'burst' })
    .expect(404);
  await agent
    .post('/api/dev/reset-limit')
    .send({ policy: 'burst' })
    .expect(204);
  const result = await agent.get('/api/burst-test').expect(200);
  expect(result.headers['x-ratelimit-remaining']).toBe('9');
});
