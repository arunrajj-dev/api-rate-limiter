const bounds = [1, 5, 10, 25, 50, 100, 250, 500, 1000, 5000];
const histogram = () => ({
  count: 0,
  sum: 0,
  buckets: Array<number>(bounds.length + 1).fill(0),
});
function observe(hist: ReturnType<typeof histogram>, value: number) {
  const index = bounds.findIndex((bound) => value <= bound);
  hist.buckets[index < 0 ? bounds.length : index]++;
  hist.count++;
  hist.sum += value;
}

export type Outcome = 'allowed' | 'rejected' | 'bypassed' | 'unavailable';

export class Metrics {
  readonly requestMs = histogram();
  readonly redisMs = histogram();
  readonly retryMs = histogram();
  readonly policies = new Map<string, Record<Outcome, number>>();
  readonly algorithms = new Map<string, number>();
  redisFailures = 0;

  request(ms: number) {
    observe(this.requestMs, ms);
  }

  decision(
    policy: string,
    algorithm: string,
    outcome: Outcome,
    ms: number,
    retry: number,
  ) {
    const counters = this.policies.get(policy) ?? {
      allowed: 0,
      rejected: 0,
      bypassed: 0,
      unavailable: 0,
    };
    counters[outcome]++;
    this.policies.set(policy, counters);
    this.algorithms.set(algorithm, (this.algorithms.get(algorithm) ?? 0) + 1);
    observe(this.redisMs, ms);
    if (retry) observe(this.retryMs, retry);
    if (outcome === 'bypassed' || outcome === 'unavailable')
      this.redisFailures++;
  }

  snapshot() {
    const totals = { allowed: 0, rejected: 0, bypassed: 0, unavailable: 0 };
    for (const row of this.policies.values()) {
      totals.allowed += row.allowed;
      totals.rejected += row.rejected;
      totals.bypassed += row.bypassed;
      totals.unavailable += row.unavailable;
    }
    const decisions = Object.values(totals).reduce(
      (sum, count) => sum + count,
      0,
    );
    return {
      totalRequests: this.requestMs.count,
      ...totals,
      rejectionRate: decisions ? totals.rejected / decisions : 0,
      redisFailures: this.redisFailures,
      bucketUpperBoundsMs: bounds,
      requestMs: this.requestMs,
      redisMs: this.redisMs,
      retryMs: this.retryMs,
      policies: Object.fromEntries(this.policies),
      algorithms: Object.fromEntries(this.algorithms),
      memory: process.memoryUsage(),
    };
  }
}
