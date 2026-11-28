import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { algorithms, policyArguments } from './policy.ts';
import type {
  Algorithm,
  RateLimitDecision,
  RateLimitPolicy,
} from './policy.ts';
import { redisOperation } from './redis.ts';
import type { LimiterRedis } from './redis.ts';

const readLua = (name: string) =>
  readFileSync(new URL('../lua/' + name + '.lua', import.meta.url), 'utf8');
const clock = readLua('clock');
const bucket = readLua('bucket');
const scripts = new Map(
  algorithms.map((algorithm) => {
    const body =
      algorithm === 'token-bucket' || algorithm === 'leaky-bucket'
        ? bucket
        : readLua(algorithm);
    const source = clock + '\n' + body;
    return [
      algorithm,
      { source, sha: createHash('sha1').update(source).digest('hex') },
    ];
  }),
);

export interface Identity {
  kind: 'ip' | 'user' | 'apikey';
  id: string;
}

const component = /^[a-z0-9][a-z0-9-]{0,63}$/;
const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export function limiterKey(
  namespace: string,
  group: string,
  identity: Identity,
  algorithm: Algorithm,
  args: string[],
) {
  if (
    !component.test(namespace) ||
    !component.test(group) ||
    !['ip', 'user', 'apikey'].includes(identity.kind) ||
    !identity.id.length ||
    identity.id.length > 256
  ) {
    throw new TypeError('Invalid rate limit key component');
  }
  return [
    'ratelimit',
    'v1',
    namespace,
    group,
    algorithm,
    identity.kind,
    digest(identity.id),
    digest(args.join(':')),
  ].join(':');
}

export class RateLimiter {
  readonly #loading = new Map<string, Promise<string>>();

  constructor(
    privateClient: LimiterRedis,
    namespace: string,
    timeoutMs: number,
  ) {
    this.client = privateClient;
    this.namespace = namespace;
    this.timeoutMs = timeoutMs;
  }
  readonly client: LimiterRedis;
  readonly namespace: string;
  readonly timeoutMs: number;

  prepare(group: string, policy: RateLimitPolicy) {
    const args = policyArguments(policy);
    const algorithm = policy.algorithm;
    const script = scripts.get(algorithm);
    if (!script) throw new TypeError('Unknown rate limit algorithm');
    if (!component.test(this.namespace) || !component.test(group))
      throw new TypeError('Invalid policy group or namespace');
    const keyFor = (identity: Identity) =>
      limiterKey(this.namespace, group, identity, algorithm, args);
    return {
      algorithm,
      group,
      configuration: { algorithm, ...policy.policy },
      keyFor,
      decide: (identity: Identity): Promise<RateLimitDecision> =>
        redisOperation(this.client, this.timeoutMs, async (redis, signal) => {
          const arguments_ =
            algorithm === 'sliding-window-log' ? [...args, randomUUID()] : args;
          const input = { keys: [keyFor(identity)], arguments: arguments_ };
          let reply;
          try {
            reply = await redis.evalSha(script.sha, input);
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !error.message.startsWith('NOSCRIPT')
            )
              throw error;
            let loading = this.#loading.get(script.sha);
            if (!loading) {
              loading = redisOperation(this.client, this.timeoutMs, (loader) =>
                loader.scriptLoad(script.source),
              ).finally(() => this.#loading.delete(script.sha));
              this.#loading.set(script.sha, loading);
            }
            await loading;
            signal.throwIfAborted();
            reply = await redis.evalSha(script.sha, input);
          }
          if (
            !Array.isArray(reply) ||
            reply.length !== 5 ||
            !reply.every(
              (item: unknown) =>
                typeof item === 'number' &&
                Number.isSafeInteger(item) &&
                item >= 0,
            ) ||
            (reply[0] !== 0 && reply[0] !== 1)
          )
            throw new Error('Invalid rate limit script reply');
          const [allowed, limit, remaining, retryAfterMs, resetAfterMs] =
            reply as number[];
          return {
            allowed: allowed === 1,
            limit,
            remaining,
            retryAfterMs,
            resetAfterMs,
          };
        }),
      reset: (identity: Identity) =>
        redisOperation(this.client, this.timeoutMs, (redis) =>
          redis.del(keyFor(identity)),
        ),
    };
  }
}

export type PreparedPolicy = ReturnType<RateLimiter['prepare']>;
