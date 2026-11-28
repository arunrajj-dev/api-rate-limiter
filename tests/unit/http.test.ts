import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/app.ts';
import { parseConfig } from '../../src/config.ts';
import { redisClient } from '../../src/redis.ts';

const client = redisClient('redis://127.0.0.1:1');
const config = parseConfig({ NODE_ENV: 'test', REQUEST_LOGS: '0' });
const app = createApp(config, client);

it('keeps process health available when Redis is unavailable', async () => {
  await request(app).get('/health').expect(200);
});
it('reports unavailable readiness', async () => {
  await request(app).get('/ready').expect(503);
});
it('fails open for the public route without fabricating quota metadata', async () => {
  const res = await request(app).get('/api/public/data').expect(200);
  expect(res.headers['x-ratelimit-limit']).toBeUndefined();
});
it('can close the public route during a Redis outage', async () => {
  await request(createApp({ ...config, PUBLIC_FAILURE_MODE: 'closed' }, client))
    .get('/api/public/data')
    .expect(503);
});
it('fails closed on login without Retry-After', async () => {
  const res = await request(app).post('/api/auth/login-demo').expect(503);
  expect(res.headers['retry-after']).toBeUndefined();
});
it('rejects a user header as authentication', async () => {
  await request(app)
    .get('/api/users/profile')
    .set('x-user-id', 'alice')
    .expect(401);
});
it('rejects unknown API keys and caller-provided tiers', async () => {
  await request(app)
    .get('/api/premium/data')
    .set('x-api-key', 'unknown')
    .set('tier', 'enterprise')
    .expect(401);
});
it('disables test credentials in production', async () => {
  await request(createApp({ ...config, NODE_ENV: 'production' }, client))
    .get('/api/premium/data')
    .set('x-api-key', 'demo-free')
    .expect(401);
});
it.each(['/api/dev/metrics', '/api/dev/baseline'])(
  'hides %s in production',
  async (path) => {
    await request(createApp({ ...config, NODE_ENV: 'production' }, client))
      .get(path)
      .expect(404);
  },
);
it('hides reset in production', async () => {
  await request(createApp({ ...config, NODE_ENV: 'production' }, client))
    .post('/api/dev/reset-limit')
    .expect(404);
});
it('rejects explicit reset identities', async () => {
  await request(app)
    .post('/api/dev/reset-limit')
    .send({ policy: 'burst', id: 'alice' })
    .expect(400);
});
it('logs structured errors without credentials or raw URLs', async () => {
  const log = vi.fn();
  await request(createApp({ ...config, REQUEST_LOGS: '1' }, client, log))
    .get('/api/premium/data?secret=value')
    .set('x-api-key', 'demo-pro')
    .expect(503);
  expect(log).toHaveBeenCalledOnce();
  const record = log.mock.calls[0][0] as string;
  expect(JSON.parse(record)).toMatchObject({
    endpoint: '/api/premium/data',
    errorClassification: 'redis_failure',
  });
  expect(record).not.toMatch(/demo-pro|secret=value|127\.0\.0\.1/);
});
