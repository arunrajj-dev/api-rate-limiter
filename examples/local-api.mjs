import { once } from 'node:events';
import { fork } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

export async function startApi(namespace, redisUrl, failureMode = 'open') {
  const child = fork(new URL('./worker.mjs', import.meta.url), [], {
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      REDIS_URL: redisUrl,
      LIMIT_NAMESPACE: namespace,
      NODE_ENV: 'test',
      REQUEST_LOGS: '0',
      PUBLIC_FAILURE_MODE: failureMode,
    },
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  try {
    const [port] = await Promise.race([
      once(child, 'message', { signal: AbortSignal.timeout(15000) }),
      once(child, 'exit').then(([code]) => {
        throw new Error('API worker exited: ' + code);
      }),
    ]);
    return {
      origin: 'http://127.0.0.1:' + port,
      stop: async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const done = once(child, 'exit');
        child.kill();
        await done;
      },
    };
  } catch (error) {
    child.kill();
    throw error;
  }
}

export async function waitForStatus(origin, path, status) {
  const deadline = performance.now() + 8000;
  do {
    try {
      const response = await fetch(origin + path, {
        signal: AbortSignal.timeout(500),
      });
      await response.arrayBuffer();
      if (response.status === status) return;
    } catch {
      // The listener or dependency can be in transition.
    }
    await delay(50);
  } while (performance.now() < deadline);
  throw new Error(path + ' did not return ' + status);
}
