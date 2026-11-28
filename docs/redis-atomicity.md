# Redis atomicity and scripting

The application computes SHA-1 over a clock/decision helper concatenated with the algorithm body. It sends one key via `KEYS[1]` and validated policy numbers through `ARGV`. On `NOSCRIPT`, each client coalesces concurrent loads for the same SHA, then tries `EVALSHA` again within the request deadline. Lua replies contain admission, policy limit, remaining capacity, retry milliseconds, and reset milliseconds.

```mermaid
sequenceDiagram
    participant A as API
    participant R as Redis
    A->>R: EVALSHA with key and arguments
    alt script missing
        R-->>A: NOSCRIPT
        A->>R: SCRIPT LOAD
        A->>R: EVALSHA
    end
    Note over R: Read, decide, write, expire atomically
    R-->>A: Decision tuple
```

Redis serializes script execution on its primary. Even separate clients cannot interleave the read, admission and write for one limiter key. Lua atomicity is isolation from concurrent commands. A Lua runtime error can leave earlier writes in place, so validate arguments before mutations. Redis TIME avoids clock disagreements between API hosts. Hashes hold counters or bucket debt, and sorted sets hold an accepted event log. Running prune operations against large sets consumes time on the Redis primary.

Redis Cluster routes keys to one of 16,384 hash slots. Each current script touches one declared key and needs no hash tag. A future multi-key policy must colocate its keys with a common hash tag for one atomic operation, which may concentrate traffic. Cluster deployment also requires a cluster-aware client, script availability on the owning node, and handling MOVED, ASK, resharding, failover and cache loss. This repository exercises standalone Redis. Redis replication and persistence are separate durability concerns. A promoted replica or restart can lose recently admitted state.
