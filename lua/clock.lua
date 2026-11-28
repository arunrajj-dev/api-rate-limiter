local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local key = KEYS[1]

local function integer(index, min, max)
  local value = tonumber(ARGV[index])
  assert(value and value >= min and value <= max and value == math.floor(value), 'invalid limiter argument')
  return value
end

local function decision(allowed, limit, remaining, retry, reset)
  return {allowed and 1 or 0, limit, math.max(0, math.floor(remaining)),
    allowed and 0 or math.max(1, math.ceil(retry)), math.ceil(reset)}
end
