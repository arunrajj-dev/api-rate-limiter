local capacity = integer(1, 1000000, 1000000000000)
local rate = integer(2, 1, 1000000000000)
local cost = integer(3, 1, capacity)
local state = redis.call('HMGET', key, 'used', 'at')
local last = tonumber(state[2]) or now
local used = tonumber(state[1]) or 0
local elapsed = math.max(0, now - last)
-- Cap elapsed before multiplication to keep the integer calculation exact.
used = math.max(0, used - math.min(elapsed, math.ceil(capacity / rate)) * rate)
local allowed = used + cost <= capacity
local skew = math.max(0, last - now)
local retry = skew + (used + cost - capacity) / rate
if allowed then
  used = used + cost
  local ttl = math.ceil(used / rate) + skew
  redis.call('HSET', key, 'used', used, 'at', math.max(now, last))
  redis.call('PEXPIRE', key, ttl)
end
return decision(allowed, capacity / 1000000, (capacity - used) / 1000000,
  retry, skew + used / rate)
