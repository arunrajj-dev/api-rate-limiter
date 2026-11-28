import { createApp } from './app.ts';
import { parseConfig } from './config.ts';
import { redisClient } from './redis.ts';

const config = parseConfig(process.env);
const client = redisClient(config.REDIS_URL);
const app = createApp(config, client);
void client
  .connect()
  .catch(() =>
    console.error(JSON.stringify({ event: 'redis_initial_connection_failed' })),
  );
const server = app.listen(config.PORT, config.HOST, () => {
  console.log(JSON.stringify({ event: 'listening', port: config.PORT }));
});
function shutdown() {
  server.close(() => {
    if (client.isOpen) client.destroy();
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
