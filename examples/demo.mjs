import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { startApi, waitForStatus } from './local-api.mjs';

const restart = process.argv.includes('--restart');
const redisUrl = restart
  ? 'redis://127.0.0.1:6379'
  : (process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
const namespace = 'demo-' + randomUUID();
const instances = [];
const compose = (...args) =>
  execFileSync('docker', ['compose', ...args], { stdio: 'inherit' });
const call = async (index, path, options) => {
  const res = await fetch(instances[index].origin + path, {
    ...options,
    signal: AbortSignal.timeout(3000),
  });
  await res.arrayBuffer();
  return res.status;
};

try {
  for (let i = 0; i < 2; i++)
    instances.push(await startApi(namespace, redisUrl));
  await Promise.all(
    instances.map(({ origin }) => waitForStatus(origin, '/ready', 200)),
  );
  const shared = await Promise.all(
    Array.from({ length: 40 }, (_, i) =>
      call(i % 2, '/api/sliding-window-log-test'),
    ),
  );
  assert.equal(shared.filter((status) => status === 200).length, 10);
  assert.equal(shared.filter((status) => status === 429).length, 30);
  const verified = [
    'fixed-window-test',
    'sliding-window-test',
    'burst-test',
    'leaky-bucket-test',
    'users/profile',
  ];
  for (const path of verified) {
    assert.equal(
      await call(0, '/api/' + path, {
        headers: { authorization: 'Bearer demo-alice' },
      }),
      200,
    );
  }
  console.log(
    JSON.stringify({
      instances: 2,
      sharedWindow: { allowed: 10, rejected: 30 },
      verified,
    }),
  );
  if (restart) {
    try {
      compose('stop', 'redis');
      await Promise.all(
        instances.map(({ origin }) => waitForStatus(origin, '/ready', 503)),
      );
      const outage = {
        health: await call(0, '/health'),
        readiness: await call(1, '/ready'),
        public: await call(0, '/api/public/data'),
        login: await call(1, '/api/auth/login-demo', { method: 'POST' }),
      };
      assert.deepEqual(outage, {
        health: 200,
        readiness: 503,
        public: 200,
        login: 503,
      });
      console.log(JSON.stringify({ outage }));
    } finally {
      compose('up', '-d', '--wait', 'redis');
    }
    await Promise.all(
      instances.map(({ origin }) => waitForStatus(origin, '/ready', 200)),
    );
    assert.equal(await call(1, '/api/sliding-window-log-test'), 200);
    console.log(JSON.stringify({ recovered: true, quotaReset: true }));
  }
} finally {
  await Promise.all(instances.map((instance) => instance.stop()));
}
