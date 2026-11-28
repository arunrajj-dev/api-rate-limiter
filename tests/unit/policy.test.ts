import { describe, expect, it } from 'vitest';
import { policyArguments } from '../../src/policy.ts';
import { limiterKey } from '../../src/limiter.ts';
import { parseConfig, proxyTrust } from '../../src/config.ts';
import { Metrics } from '../../src/metrics.ts';

describe('policy validation', () => {
  it.each([0, -1, 0.0001, Infinity, NaN, 2.1234])(
    'rejects a rate of %s',
    (refillTokensPerSecond) => {
      expect(() =>
        policyArguments({
          algorithm: 'token-bucket',
          policy: { capacity: 10, cost: 1, refillTokensPerSecond },
        }),
      ).toThrow();
    },
  );
  it.each([0, -1, 11, 1e12, 1.1])('rejects a cost of %s', (cost) => {
    expect(() =>
      policyArguments({
        algorithm: 'token-bucket',
        policy: { capacity: 10, cost, refillTokensPerSecond: 1 },
      }),
    ).toThrow();
  });
  it.each([0, 86_400_001, 1.5])('rejects a window of %s', (windowMs) => {
    expect(() =>
      policyArguments({
        algorithm: 'fixed-window',
        policy: { windowMs, limit: 1 },
      }),
    ).toThrow();
  });
  it('scales fractional refill exactly', () => {
    expect(
      policyArguments({
        algorithm: 'token-bucket',
        policy: { capacity: 10, cost: 2, refillTokensPerSecond: 0.125 },
      }),
    ).toEqual(['10000000', '125', '2000000']);
  });
  it('rejects an invalid URL scheme', () => {
    expect(() => parseConfig({ REDIS_URL: 'https://localhost' })).toThrow();
  });
  it('rejects an invalid timeout', () => {
    expect(() => parseConfig({ REDIS_TIMEOUT_MS: '0' })).toThrow();
  });
  it.each(['true', '1', '0.0.0.0/0', 'localhost'])(
    'rejects generic proxy trust %s',
    (value) => {
      expect(() => proxyTrust(value)).toThrow();
    },
  );
  it('trusts only an explicit proxy', () => {
    const check = proxyTrust('192.0.2.10');
    expect(typeof check === 'function' && check('192.0.2.10')).toBe(true);
    expect(typeof check === 'function' && check('192.0.2.11')).toBe(false);
  });
});

describe('key construction', () => {
  const key = (group: string, id = 'alice') =>
    limiterKey('test', group, { kind: 'user', id }, 'fixed-window', [
      '3',
      '1000',
    ]);
  it('rejects namespace injection through group names', () => {
    expect(() => key('group:{x}')).toThrow();
  });
  it('hashes identities that contain delimiters', () => {
    expect(key('profile', 'secret:{x}')).not.toMatch(/secret|[{}]/);
  });
  it('isolates identities', () =>
    expect(key('profile')).not.toBe(key('profile', 'bob')));
  it('isolates groups', () => expect(key('profile')).not.toBe(key('other')));
  it('bounds identity size', () =>
    expect(() => key('profile', 'a'.repeat(257))).toThrow());
});

it('records decisions, failures, and bucket counts using bounded labels', () => {
  const metrics = new Metrics();
  metrics.request(5);
  metrics.decision('login', 'sliding-window-log', 'rejected', 2, 100);
  metrics.decision('login', 'sliding-window-log', 'unavailable', 3, 0);
  expect(metrics.snapshot()).toMatchObject({
    totalRequests: 1,
    rejected: 1,
    rejectionRate: 0.5,
    redisFailures: 1,
    retryMs: { count: 1 },
    algorithms: { 'sliding-window-log': 2 },
  });
});
