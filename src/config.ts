import { z } from 'zod';
import { BlockList, isIP } from 'node:net';

const schema = z.object({
  NODE_ENV: z
    .enum(['development', 'test', 'production'])
    .default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).default('redis://127.0.0.1:6379'),
  REDIS_TIMEOUT_MS: z.coerce.number().int().min(10).max(5000).default(150),
  LIMIT_NAMESPACE: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
    .default('local'),
  PUBLIC_FAILURE_MODE: z.enum(['open', 'closed']).default('open'),
  TRUSTED_PROXIES: z.string().default(''),
  REQUEST_LOGS: z.enum(['0', '1']).default('1'),
});
export type Config = z.infer<typeof schema>;
export const parseConfig = (env: Record<string, string | undefined>) =>
  schema.parse(env);

export function proxyTrust(value: string) {
  if (!value) return false;
  const list = new BlockList();
  for (const address of value.split(',').map((entry) => entry.trim())) {
    const family = isIP(address);
    if (!family)
      throw new TypeError('TRUSTED_PROXIES requires explicit IP addresses');
    list.addAddress(address, family === 6 ? 'ipv6' : 'ipv4');
  }
  return (address: string) =>
    list.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}
