import { z } from 'zod';

export const algorithms = [
  'fixed-window',
  'sliding-window-counter',
  'sliding-window-log',
  'token-bucket',
  'leaky-bucket',
] as const;
export type Algorithm = (typeof algorithms)[number];

const capacity = z.number().int().min(1).max(1_000_000);
const window = z
  .object({
    limit: capacity,
    windowMs: z.number().int().min(1).max(86_400_000),
  })
  .strict();
const bucket = (rateField: 'refillTokensPerSecond' | 'drainPerSecond') =>
  z
    .object({
      capacity,
      cost: capacity,
      [rateField]: z.number().min(0.001).max(1_000_000),
    })
    .strict();

export interface Policies {
  'fixed-window': z.infer<typeof window>;
  'sliding-window-counter': z.infer<typeof window>;
  'sliding-window-log': z.infer<typeof window>;
  'token-bucket': {
    capacity: number;
    cost: number;
    refillTokensPerSecond: number;
  };
  'leaky-bucket': { capacity: number; cost: number; drainPerSecond: number };
}

export type RateLimitPolicy = {
  [A in Algorithm]: { algorithm: A; policy: Policies[A] };
}[Algorithm];

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterMs: number;
  resetAfterMs: number;
}

export function policyArguments(config: RateLimitPolicy): string[] {
  if (
    config.algorithm === 'token-bucket' ||
    config.algorithm === 'leaky-bucket'
  ) {
    const field =
      config.algorithm === 'token-bucket'
        ? 'refillTokensPerSecond'
        : 'drainPerSecond';
    bucket(field).parse(config.policy);
    const { capacity, cost } = config.policy;
    const rate =
      config.algorithm === 'token-bucket'
        ? config.policy.refillTokensPerSecond
        : config.policy.drainPerSecond;
    const scaledRate = Math.round(rate * 1000);
    if (cost > capacity || scaledRate / 1000 !== rate) {
      throw new RangeError(
        'Cost must fit capacity and the rate must be a multiple of 0.001',
      );
    }
    return [capacity * 1_000_000, scaledRate, cost * 1_000_000].map(String);
  }

  const { limit, windowMs } = window.parse(config.policy);
  return [String(limit), String(windowMs)];
}
