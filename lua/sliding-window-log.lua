local limit = integer(1, 1, 1000000)
local window = integer(2, 1, 86400000)
local member = ARGV[3]
assert(member and #member == 36, 'invalid log member')
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
local allowed = count < limit
if allowed then
  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, window)
  count = count + 1
end
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
local newest = redis.call('ZRANGE', key, -1, -1, 'WITHSCORES')
return decision(allowed, limit, limit - count, tonumber(oldest[2]) + window - now,
  tonumber(newest[2]) + window - now)
