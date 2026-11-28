import type { Request, RequestHandler } from 'express';
import type { Identity, PreparedPolicy } from './limiter.ts';
import type { RateLimitDecision } from './policy.ts';
import type { Metrics, Outcome } from './metrics.ts';

interface Options {
  keyResolver: (request: Request) => Identity | undefined;
  policy: PreparedPolicy | ((request: Request) => PreparedPolicy);
  failureMode?: 'open' | 'closed';
  exempt?: (request: Request) => boolean;
  metrics: Metrics;
  log?: (record: Record<string, unknown>) => void;
}

export function rateLimit(options: Options): RequestHandler {
  return async (req, res, next) => {
    if (options.exempt?.(req)) return next();
    const identity = options.keyResolver(req);
    if (!identity) {
      res
        .status(401)
        .json({ success: false, error: { code: 'IDENTITY_REQUIRED' } });
      return;
    }
    const policy =
      typeof options.policy === 'function'
        ? options.policy(req)
        : options.policy;
    const start = performance.now();
    let decision: RateLimitDecision | undefined;
    let errorClassification: string | undefined;
    let outcome: Outcome;
    try {
      decision = await policy.decide(identity);
      outcome = decision.allowed ? 'allowed' : 'rejected';
    } catch (error) {
      errorClassification =
        error instanceof Error && error.name === 'RedisDeadlineError'
          ? 'redis_timeout'
          : 'redis_failure';
      outcome = options.failureMode === 'open' ? 'bypassed' : 'unavailable';
    }
    const durationMs = performance.now() - start;
    options.metrics.decision(
      policy.group,
      policy.algorithm,
      outcome,
      durationMs,
      decision?.retryAfterMs ?? 0,
    );
    options.log?.({
      requestId: res.locals.requestId,
      endpoint: String(req.route?.path ?? policy.group),
      policy: policy.group,
      algorithm: policy.algorithm,
      decision: outcome,
      durationMs,
      errorClassification,
    });
    res.set('Cache-Control', 'no-store');
    if (!decision) {
      if (outcome === 'bypassed') return next();
      res
        .status(503)
        .json({ success: false, error: { code: 'LIMITER_UNAVAILABLE' } });
      return;
    }
    res.set({
      'X-RateLimit-Policy': policy.group,
      'X-RateLimit-Limit': String(decision.limit),
      'X-RateLimit-Remaining': String(decision.remaining),
      'X-RateLimit-Reset': String(Math.ceil(decision.resetAfterMs / 1000)),
    });
    if (decision.allowed) return next();
    const retryAfterSeconds = Math.ceil(decision.retryAfterMs / 1000);
    res
      .set('Retry-After', String(retryAfterSeconds))
      .status(429)
      .json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please try again later.',
        },
        retryAfterSeconds,
      });
  };
}
