# Designing a Distributed API Rate Limiting System Using Redis

An API should bound repeated work even when a load balancer sends each request to a different process. The functional requirements are endpoint-specific and tier-specific quotas, reliable identity resolution, weighted costs, and a predictable client response. The non-functional goals are atomic admission across replicas, bounded dependency latency, bounded state for typical workloads and visible degradation.

## Request flow and identities

```mermaid
flowchart TD
    A[Incoming Express request] --> B[Resolve trusted IP or verified credential]
    B --> C[Select registered route and tier policy]
    C --> D[Evaluate Redis script]
    D --> E[Attach metadata and route or reject]
```

Identity is an IP for public routes, verified fixture user for profile and verified key identity for premium data. The backend determines tier. A key contains namespace, route group, algorithm, identity kind, identity digest and policy digest. Expected steady-state state is proportional to active identities for counters and buckets, and to accepted events for logs. TTL bounds idle retention, and a high-cardinality traffic spike still requires upstream controls.

## Fixed window

```mermaid
flowchart LR
    A[Last millisecond of one window] --> B[Up to full quota]
    B --> C[Next aligned window]
    C --> D[Up to full quota again]
```

A Redis hash stores a count and its Unix interval. A new interval gives fresh quota, so cross-boundary bursts can nearly double the intended short-term rate.

## Sliding-window counter

Keep the previous and current count and interpolate the previous window's overlap. It has constant cost and memory. Arrivals clustered in one portion of the previous window can skew its estimate.

## Sliding-window log

```mermaid
flowchart LR
    A[Read Redis time] --> B[Prune at or before cutoff]
    B --> C[Count remaining entries]
    C --> D{Room for candidate?}
    D -->|Yes| E[Insert timestamp and UUID]
    D -->|No| F[Retry when oldest expires]
```

A sorted set retains every accepted event inside the rolling interval. This provides exact millisecond-scale accounting, with memory proportional to the limit and pruning work proportional to expired members.

## Token bucket

```mermaid
flowchart LR
    A[Stored debt and timestamp] --> B[Subtract elapsed refill from debt]
    B --> C{Does cost fit?}
    C -->|Yes| D[Debit and persist]
    C -->|No| E[Compute required refill time]
```

The default policy can express passing a short burst while preserving the sustained rate. A fixed-point representation avoids accumulated floating-point token drift. Admission of a weighted request depends on whether its entire cost fits.

## Leaky bucket

The meter admits work when the new virtual backlog fits capacity and rejects overflow. Constant drain restores capacity. A queue-based shaper would schedule downstream work at a fixed pace, adding waiting and queue memory.

## Atomicity and distributed scaling

```mermaid
sequenceDiagram
    API->>Redis: EVALSHA
    Redis->>Redis: TIME, read, decide, write, expire
    Redis-->>API: Admission and delays
```

```mermaid
flowchart LR
    C[Clients] --> L[Load balancer]
    L --> A[Express A]
    L --> B[Express B]
    A --> R[(Redis)]
    B --> R
```

Lua keeps concurrent requests from both processes from reading and spending the same quota. Adding API processes increases HTTP capacity while every hot identity still serializes on its Redis owner. Cluster can distribute independent keys across hash slots. A multi-key policy requires keys on the same slot, a cluster-aware client and script recovery on the owner. Replication lag, eviction and persistence trade-offs can restore capacity prematurely after failover. See [Redis atomicity](redis-atomicity.md).

## Dependency behavior

```mermaid
flowchart TD
    A[Timeout or Redis error] --> B{Failure mode}
    B -->|Open| C[Continue public request]
    B -->|Closed| D[Return 503]
    A --> E[Readiness returns 503]
    A --> F[Liveness remains 200]
```

Fast queue limits and a command deadline preserve an application response under high Redis latency. Reconnect and reload scripts after failure. A locally timed-out command may still execute on Redis. Public reads can bypass quota, while login traffic fails closed.

## Decision lifecycle and HTTP

```mermaid
flowchart TD
    A[Validated key and policy] --> B[Redis decision]
    B --> C{Allowed?}
    C -->|Yes| D[Quota headers, route handler]
    C -->|No| E[Quota headers, 429 and Retry-After]
    D --> F[Observe request latency]
    E --> F
```

Retry delay indicates when the same cost could fit under the observed state, assuming no competing traffic. The reset delay depends on the algorithm. Responses and telemetry exclude raw identity and credentials.

## Observability and benchmarks

Track allowed, rejected, bypassed and unavailable outcomes by policy, with stable-cardinality algorithm labels. Separate HTTP latency from the Redis evaluation duration. Monitor process memory and Redis memory as the number of active identities or log size increases. Compare wall-clock throughput and tail latency to the baseline, and count 429s separately from errors. The local load results are reproducible for the documented workload and depend on host and Redis deployment. See [benchmarking](benchmarking.md) and the [comparison table](algorithm-comparison.md) for the memory, complexity, distribution and algorithm trade-offs.
