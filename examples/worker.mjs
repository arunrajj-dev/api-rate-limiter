import { createApp } from '../dist/app.js';
import { parseConfig } from '../dist/config.js';
import { redisClient } from '../dist/redis.js';

const config = parseConfig(process.env);
const client = redisClient(config.REDIS_URL);
void client.connect().catch(() => {});
const app = createApp(config, client);
const server = app.listen(0, '127.0.0.1', () =>
  process.send(server.address().port),
);
process.on('disconnect', () => {
  if (client.isOpen) client.destroy();
  server.close();
});
