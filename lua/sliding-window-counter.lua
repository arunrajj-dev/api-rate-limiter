local limit = integer(1, 1, 1000000)
local window = integer(2, 1, 86400000)
local elapsed = now % window
local epoch = math.floor(now / window)
local state = redis.call('HMGET', key, 'epoch', 'current', 'previous')
local stored = tonumber(state[1])
local current = stored == epoch and tonumber(state[2]) or 0
local previous = 0
if stored == epoch then
  previous = tonumber(state[3])
elseif stored == epoch - 1 then
  previous = tonumber(state[2])
end
-- Keep the weighted count as an exact integer numerator.
local usage = current * window + previous * (window - elapsed)
local budget = (limit - 1) * window
local allowed = usage <= budget
local retry = 0
if allowed then
  usage = usage + window
  current = current + 1
  redis.call('HSET', key, 'epoch', epoch, 'current', current, 'previous', previous)
  redis.call('PEXPIRE', key, 2 * window - elapsed)
elseif current < limit then
  retry = (usage - budget) / previous
else
  retry = window - elapsed + window / current
end
local reset = current > 0 and 2 * window - elapsed or window - elapsed
return decision(allowed, limit, (limit * window - usage) / window, retry, reset)
