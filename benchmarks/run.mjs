import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { platform, arch, cpus } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { redisClient } from '../dist/redis.js';
import { startApi, waitForStatus } from '../examples/local-api.mjs';
import { percentile, toCsv } from './results.mjs';

const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const redis = redisClient(redisUrl);
const namespace = 'bench-' + randomUUID();
const connections = 20;
const durationMs = 3000;
const workers = [];
const rows = [];
const request = (url, options) =>
  fetch(url, { ...options, signal: AbortSignal.timeout(3000) });
const snapshots = (targets) =>
  Promise.all(
    targets.map(async ({ origin }) =>
      (await request(origin + '/api/dev/metrics')).json(),
    ),
  );
const redisInfo = async (field, key) => {
  const result = await redis.info(field);
  return new RegExp('^' + key + ':(.+)$', 'm').exec(result)?.[1].trim();
};

async function sample(name, path, targets, failed = false, method = 'GET') {
  const before = await snapshots(targets);
  const memoryBefore = failed
    ? null
    : Number(await redisInfo('memory', 'used_memory'));
  const latencies = [];
  const counts = {
    allowed: 0,
    rejected: 0,
    unavailable: 0,
    applicationErrors: 0,
    transportErrors: 0,
  };
  const start = performance.now();
  await Promise.all(
    Array.from({ length: connections }, async (_, i) => {
      const url = targets[i % targets.length].origin + path;
      while (performance.now() - start < durationMs) {
        const sent = performance.now();
        try {
          const response = await request(url, { method });
          await response.arrayBuffer();
          if (response.ok) counts.allowed++;
          else if (response.status === 429) counts.rejected++;
          else if (response.status === 503) counts.unavailable++;
          else counts.applicationErrors++;
        } catch {
          counts.transportErrors++;
        }
        latencies.push(performance.now() - sent);
      }
    }),
  );
  const elapsed = performance.now() - start;
  const after = await snapshots(targets);
  const delta = (key) =>
    after.reduce(
      (total, snapshot, i) =>
        total + snapshot.redisMs[key] - before[i].redisMs[key],
      0,
    );
  const total = latencies.length;
  const row = {
    scenario: name,
    total,
    ...counts,
    elapsedMs: Math.round(elapsed),
    medianMs: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    p99Ms: total >= 100 ? percentile(latencies, 0.99) : null,
    requestsPerSecond: (total * 1000) / elapsed,
    redisOperationMeanMs: delta('count') ? delta('sum') / delta('count') : null,
    errorRate:
      (counts.unavailable + counts.applicationErrors + counts.transportErrors) /
      total,
    apiRssBytes: after.reduce((sum, item) => sum + item.memory.rss, 0),
    redisUsedMemoryDeltaBytes: failed
      ? null
      : Number(await redisInfo('memory', 'used_memory')) - memoryBefore,
    instances: targets.length,
    nodeVersion: process.version,
    redisVersion: failed ? null : await redisInfo('server', 'redis_version'),
  };
  rows.push(row);
  console.log(name, JSON.stringify(counts));
}
const connectTimeout = setTimeout(() => {
  if (redis.isOpen && !redis.isReady) redis.destroy();
}, 2500);
const unreachable = createServer((socket) => socket.destroy());
try {
  await redis.connect();
  clearTimeout(connectTimeout);
  unreachable.listen(0, '127.0.0.1');
  await once(unreachable, 'listening');
  for (const url of [
    redisUrl,
    redisUrl,
    'redis://127.0.0.1:' + unreachable.address().port,
  ]) {
    workers.push(await startApi(namespace, url));
  }
  const [first, second, outage] = workers;
  await Promise.all(
    [first, second].map(({ origin }) => waitForStatus(origin, '/ready', 200)),
  );
  await waitForStatus(outage.origin, '/ready', 503);
  for (const [name, path] of [
    ['baseline', '/api/dev/baseline'],
    ['fixed-window', '/api/fixed-window-test'],
    ['sliding-window-counter', '/api/sliding-window-test'],
    ['sliding-window-log', '/api/sliding-window-log-test'],
    ['token-bucket', '/api/burst-test'],
    ['leaky-bucket', '/api/leaky-bucket-test'],
  ])
    await sample(name, path, [first]);
  const reset = await request(first.origin + '/api/dev/reset-limit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ policy: 'exact' }),
  });
  if (reset.status !== 204)
    throw new Error('Could not reset the benchmark identity');
  await sample('multi-instance', '/api/sliding-window-log-test', [
    first,
    second,
  ]);
  await sample('outage-open', '/api/public/data', [outage], true);
  await sample('outage-closed', '/api/auth/login-demo', [outage], true, 'POST');
  const output = new URL('./results/', import.meta.url);
  await mkdir(output, { recursive: true });
  const metadata = {
    measuredAt: new Date().toISOString(),
    platform: platform(),
    architecture: arch(),
    logicalCpus: cpus().length,
    cpu: cpus()[0]?.model,
    connections,
    durationMs,
  };
  await writeFile(
    new URL('local.json', output),
    JSON.stringify({ metadata, rows }, null, 2) + '\n',
  );
  await writeFile(new URL('local.csv', output), toCsv(rows));
} finally {
  clearTimeout(connectTimeout);
  await Promise.all(workers.map((worker) => worker.stop()));
  unreachable.close();
  if (redis.isOpen) redis.destroy();
}
