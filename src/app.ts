import express from 'express';
import type { ErrorRequestHandler, Request } from 'express';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import { proxyTrust } from './config.ts';
import type { Config } from './config.ts';
import { RateLimiter } from './limiter.ts';
import type { Identity, PreparedPolicy } from './limiter.ts';
import { Metrics } from './metrics.ts';
import { rateLimit } from './middleware.ts';
import { redisOperation } from './redis.ts';
import type { LimiterRedis } from './redis.ts';

const users = new Map([
  ['demo-alice', 'alice'],
  ['demo-bob', 'bob'],
]);
const apikeys = new Map<
  string,
  { id: string; tier: 'free' | 'pro' | 'enterprise' }
>([
  ['demo-free', { id: 'free-demo', tier: 'free' }],
  ['demo-free-alt', { id: 'free-demo-alt', tier: 'free' }],
  ['demo-pro', { id: 'pro-demo', tier: 'pro' }],
  ['demo-enterprise', { id: 'enterprise-demo', tier: 'enterprise' }],
] as const);
const tiers = { free: [10, 1], pro: [50, 5], enterprise: [200, 20] } as const;

function ip(req: Request): Identity | undefined {
  const address = req.ip?.replace(/^::ffff:(?=\d+\.)/i, '');
  if (!address || !isIP(address)) return;
  const normalized =
    isIP(address) === 6
      ? new URL('http://[' + address.split('%')[0] + ']').hostname
      : address;
  return { kind: 'ip', id: normalized };
}

export function createApp(
  config: Config,
  client: LimiterRedis,
  writeLog = console.log,
) {
  const app = express();
  const metrics = new Metrics();
  const limiter = new RateLimiter(
    client,
    config.LIMIT_NAMESPACE,
    config.REDIS_TIMEOUT_MS,
  );
  const dev = config.NODE_ENV !== 'production';
  app.disable('x-powered-by');
  app.set('trust proxy', proxyTrust(config.TRUSTED_PROXIES));
  app.use((_req, res, next) => {
    const id = randomUUID();
    const start = performance.now();
    res.locals.requestId = id;
    res.set('X-Request-Id', id);
    res.on('finish', () => metrics.request(performance.now() - start));
    next();
  });

  const user = (req: Request): Identity | undefined => {
    const credential = /^Bearer (\S+)$/i.exec(
      req.get('authorization') ?? '',
    )?.[1];
    const id = dev && credential ? users.get(credential) : undefined;
    return id ? { kind: 'user', id } : undefined;
  };
  const apiKey = (req: Request) =>
    dev ? apikeys.get(req.get('x-api-key') ?? '') : undefined;
  const apiIdentity = (req: Request): Identity | undefined => {
    const verified = apiKey(req);
    return verified ? { kind: 'apikey', id: verified.id } : undefined;
  };
  const token = (
    group: string,
    capacity: number,
    refillTokensPerSecond: number,
    cost = 1,
  ) =>
    limiter.prepare(group, {
      algorithm: 'token-bucket',
      policy: { capacity, refillTokensPerSecond, cost },
    });
  const windowed = (
    group: string,
    algorithm: 'fixed-window' | 'sliding-window-log' | 'sliding-window-counter',
    limit: number,
  ) =>
    limiter.prepare(group, { algorithm, policy: { limit, windowMs: 60_000 } });
  const premium = {
    free: token('premium-free', ...tiers.free),
    pro: token('premium-pro', ...tiers.pro),
    enterprise: token('premium-enterprise', ...tiers.enterprise),
  };
  const publicPolicy = token('public', 20, 2);
  const userPolicy = token('profile', 10, 1);
  const burst = token('burst', 10, 1);
  const sliding = windowed('sliding', 'sliding-window-counter', 10);
  const exact = windowed('exact', 'sliding-window-log', 10);
  const fixed = windowed('fixed', 'fixed-window', 10);
  const login = windowed('login', 'sliding-window-log', 5);
  const leaky = limiter.prepare('leaky', {
    algorithm: 'leaky-bucket',
    policy: { capacity: 10, cost: 2, drainPerSecond: 1 },
  });
  const premiumPolicy = (req: Request) => premium[apiKey(req)?.tier ?? 'free'];
  const middleware = (
    policy: PreparedPolicy | ((req: Request) => PreparedPolicy),
    keyResolver = ip,
    failureMode: 'open' | 'closed' = 'closed',
  ) =>
    rateLimit({
      policy,
      keyResolver,
      failureMode,
      metrics,
      log:
        config.REQUEST_LOGS === '1'
          ? (record) => writeLog(JSON.stringify(record))
          : undefined,
    });
  const data: express.RequestHandler = (_req, res) => {
    res.json({ success: true, data: 'demo' });
  };

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/ready', async (_req, res) => {
    try {
      await redisOperation(client, config.REDIS_TIMEOUT_MS, (redis) =>
        redis.ping(),
      );
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });
  app.get(
    '/api/public/data',
    middleware(publicPolicy, ip, config.PUBLIC_FAILURE_MODE),
    data,
  );
  app.get('/api/users/profile', middleware(userPolicy, user), data);
  app.post('/api/auth/login-demo', middleware(login), data);
  app.get('/api/premium/data', middleware(premiumPolicy, apiIdentity), data);
  app.get('/api/burst-test', middleware(burst), data);
  app.get('/api/sliding-window-test', middleware(sliding), data);
  app.get('/api/sliding-window-log-test', middleware(exact), data);
  app.get('/api/fixed-window-test', middleware(fixed), data);
  app.get('/api/leaky-bucket-test', middleware(leaky), data);

  if (dev) {
    const loopback: express.RequestHandler = (req, res, next) => {
      const peer = req.socket.remoteAddress?.replace(/^::ffff:/, '');
      if (
        (peer === '127.0.0.1' || peer === '::1') &&
        !req.get('x-forwarded-for') &&
        !req.get('forwarded')
      )
        return next();
      res.sendStatus(404);
    };
    const resettable = {
      public: publicPolicy,
      burst,
      sliding,
      exact,
      fixed,
      leaky,
    };
    const registered = [
      ...Object.values(resettable),
      userPolicy,
      login,
      ...Object.values(premium),
    ];
    app.get('/api/dev/baseline', loopback, data);
    app.get('/api/dev/metrics', loopback, (_req, res) => {
      res.json({
        ...metrics.snapshot(),
        config: {
          mode: config.NODE_ENV,
          timeoutMs: config.REDIS_TIMEOUT_MS,
          publicFailureMode: config.PUBLIC_FAILURE_MODE,
          policies: Object.fromEntries(
            registered.map((rule) => [rule.group, rule.configuration]),
          ),
        },
      });
    });

    const body = z
      .object({
        policy: z.enum([
          'public',
          'burst',
          'sliding',
          'exact',
          'fixed',
          'leaky',
        ]),
      })
      .strict();
    app.post(
      '/api/dev/reset-limit',
      loopback,
      express.json({ limit: '1kb' }),
      async (req, res) => {
        const parsed = body.safeParse(req.body);
        const identity = ip(req);
        if (!parsed.success || !identity) {
          res.sendStatus(400);
          return;
        }
        try {
          await resettable[parsed.data.policy].reset(identity);
          res.sendStatus(204);
        } catch {
          res.sendStatus(503);
        }
      },
    );
  }
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    const status =
      error.status === 400 || error.status === 413 ? error.status : 500;
    res.status(status).json({
      success: false,
      error: { code: status === 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST' },
    });
  };
  app.use(handleError);
  return app;
}
