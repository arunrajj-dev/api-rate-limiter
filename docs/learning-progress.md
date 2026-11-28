# Learning progress

The implementation progresses from aligned counters to exact rolling accounting and fixed-point buckets. The local tests cover policy validation, HTTP behavior, Lua boundaries, multiple Redis clients and key cleanup checks. The two-process example exercises restart and script-cache recovery. The benchmark separates intended denials from application and transport errors. For a next design exercise, reason through replica promotion, mixed-version rollout and the cost of global quotas across multiple shards.
