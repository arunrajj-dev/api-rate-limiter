import { expect, it } from 'vitest';
// @ts-expect-error The benchmark formatter is a standalone JavaScript module.
import { percentile, toCsv } from '../../benchmarks/results.mjs';

it('exports stable CSV columns and escapes quotes and commas', () => {
  expect(toCsv([{ scenario: 'two,"workers"', rejected: 90, p99: null }])).toBe(
    'scenario,rejected,p99\n"two,""workers""","90",\n',
  );
});
it('reports nearest-rank percentiles without mutating input', () => {
  const samples = [5, 1, 2];
  expect(percentile(samples, 0.5)).toBe(2);
  expect(samples).toEqual([5, 1, 2]);
  expect(percentile([], 0.95)).toBeNull();
});
