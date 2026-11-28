local limit = integer(1, 1, 1000000)
local window = integer(2, 1, 86400000)
local reset = window - now % window
local state = redis.call('HMGET', key, 'epoch', 'count')
local epoch = math.floor(now / window)
local count = tonumber(state[1]) == epoch and tonumber(state[2]) or 0
local allowed = count < limit
if allowed then
  count = count + 1
  redis.call('HSET', key, 'epoch', epoch, 'count', count)
  redis.call('PEXPIRE', key, reset)
end
return decision(allowed, limit, limit - count, reset, reset)
