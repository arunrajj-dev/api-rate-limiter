import { createClient } from 'redis';

export function redisClient(url: string) {
  const client = createClient({
    url,
    disableOfflineQueue: true,
    commandsQueueMaxLength: 1024,
    socket: {
      connectTimeout: 1000,
      reconnectStrategy: (attempt) =>
        Math.min(50 * 2 ** Math.min(attempt, 5), 1000),
    },
  });
  client.on('error', () => {
    // Decisions and readiness report failures without exposing connection strings.
  });
  return client;
}

export type LimiterRedis = ReturnType<typeof redisClient>;

export async function redisOperation<T>(
  client: LimiterRedis,
  timeoutMs: number,
  run: (redis: LimiterRedis, signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error('Redis operation timed out');
      error.name = 'RedisDeadlineError';
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      deadline,
      run(client.withAbortSignal(controller.signal), controller.signal),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
