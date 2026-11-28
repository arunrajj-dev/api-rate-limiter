# Rate-limiting interview questions

The code excerpts refer to the current implementation or illustrate the Redis operation under discussion.

## 1. What is rate limiting?

**30-second answer.** Admit requests while an identity has quota.

**Two-minute discussion.** Redis stores quota by identity and route. One Lua evaluation measures available capacity and either spends it or rejects the arrival.

```lua
if allowed then count = count + 1 end
```

**Practical use.** Limit calls to the public data route.

**Common mistake.** Counting all traffic in one key punishes unrelated callers.

**Trade-off.** Narrower identity partitions increase fairness and storage.

**Follow-up.** Should denied attempts consume quota?

## 2. Why do APIs need rate limiting?

**30-second answer.** Bound repeated work and protect shared capacity.

**Two-minute discussion.** One caller can repeatedly use a CPU, database or upstream bottleneck. Apply a policy that matches the cost and reject work before invoking the handler.

```typescript
{ capacity: 10, cost: 2, drainPerSecond: 1 }
```

**Practical use.** Protect an expensive read with weighted cost.

**Common mistake.** Using one unit for every workload can underprice expensive operations.

**Trade-off.** Lower quotas protect resources and can reject legitimate bursts.

**Follow-up.** Where would you put the earliest enforcement point?

## 3. What is the difference between rate limiting and throttling?

**30-second answer.** Rate limiting describes the policy. Throttling is how the service constrains excess traffic.

**Two-minute discussion.** A service can reject, delay or queue traffic above a rate. This project uses immediate admission or rejection. The leaky meter does not delay the handler.

```typescript
if (decision.allowed) return next();
```

**Practical use.** Return 429 for a saturated burst endpoint.

**Common mistake.** Treating a rejection meter as a downstream work scheduler.

**Trade-off.** Queueing trades latency and memory for smoother execution.

**Follow-up.** When would buffering help?

## 4. What is a fixed-window counter?

**30-second answer.** A counter for each aligned time interval.

**Two-minute discussion.** Take the floor of Redis milliseconds divided by the window. Reuse the count only for the current epoch and set TTL until the boundary.

```lua
local epoch = math.floor(now / window)
```

**Practical use.** Simple per-IP diagnostic quota.

**Common mistake.** Measuring alignment from different host clocks.

**Trade-off.** Constant storage comes with boundary bursts.

**Follow-up.** How does TTL differ from epoch alignment?

## 5. What is the fixed-window boundary problem?

**30-second answer.** A client can spend adjacent quotas nearly at once.

**Two-minute discussion.** A full quota at the end of one window and a full quota after rollover satisfy both aligned counters while nearly doubling arrivals in a short rolling interval.

```lua
local reset = window - now % window
```

**Practical use.** The fixed-window demonstration shows consecutive bursts.

**Common mistake.** Assuming ten per aligned minute means ten in every rolling minute.

**Trade-off.** Reducing window size changes burst shape without eliminating the discontinuity.

**Follow-up.** Which algorithm enforces a rolling bound?

## 6. What is a sliding-window counter?

**30-second answer.** Estimate rolling usage from two fixed counters.

**Two-minute discussion.** Use the current count plus the previous count weighted by overlap. The implementation tests the candidate against an integer numerator to avoid floating-point boundary error.

```lua
local usage = current * window + previous * (window - elapsed)
```

**Practical use.** Public workloads needing cheap approximate rolling counts.

**Common mistake.** Treating a previous count as evenly distributed observed timestamps.

**Trade-off.** Constant storage with approximation bias.

**Follow-up.** When is the estimator overly conservative?

## 7. What is a sliding-window log?

**30-second answer.** Keep an event for every admitted request within the rolling interval.

**Two-minute discussion.** Prune scores at or before the cutoff, count survivors, and add the request with a unique member. The oldest score determines when a new slot opens.

```lua
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
```

**Practical use.** Five login attempts per rolling minute.

**Common mistake.** Using the millisecond alone as a member ID overwrites simultaneous arrivals.

**Trade-off.** Exact accounting stores up to one member per admitted request.

**Follow-up.** What happens when a burst expires together?

## 8. How do sliding counters and exact sliding logs differ?

**30-second answer.** Counters estimate, while logs preserve timestamps.

**Two-minute discussion.** The interpolator retains two aggregate counts and assumes uniform distribution. The log can determine exactly which accepted arrivals are still in scope at the configured time resolution.

```lua
local count = redis.call('ZCARD', key)
```

**Practical use.** Use interpolation for general data and a log for strict login attempts.

**Common mistake.** Expecting identical outcomes on clustered traffic.

**Trade-off.** Memory and prune costs rise with log size.

**Follow-up.** Can approximate accounting admit above the exact rolling budget?

## 9. What is a token bucket?

**30-second answer.** Spend tokens that are restored at a fixed rate up to capacity.

**Two-minute discussion.** Store token debt in fixed-point units. Subtract refill earned since the last debit. Admit only if the candidate fits. Redis time keeps API host clocks out of the calculation.

```lua
local allowed = used + cost <= capacity
```

**Practical use.** Allow a ten-request burst and refill by one per second.

**Common mistake.** Resetting a timestamp without accounting for fractional tokens.

**Trade-off.** Burst capacity and sustained rate can be tuned separately.

**Follow-up.** How would you support weighted requests?

## 10. What is a leaky bucket?

**30-second answer.** Here it is a virtual backlog that drains and rejects overflow.

**Two-minute discussion.** Each accepted request adds its cost to a bounded backlog. Elapsed time drains backlog. The handler runs immediately and retry delay describes when space will be available.

```lua
local retry = skew + (used + cost - capacity) / rate
```

**Practical use.** Meter a route with weighted work.

**Common mistake.** Promising fixed-rate downstream execution from this admission meter.

**Trade-off.** A queue-based shaper improves smoothing while adding delay and storage.

**Follow-up.** How is the backlog related to token balance?

## 11. When would you prefer token bucket?

**30-second answer.** When legitimate clients burst briefly but should obey a sustained rate.

**Two-minute discussion.** Capacity expresses how much work may arrive together. Refill sets the long-run average after depletion. A route with a strict rolling count may instead need an exact log.

```typescript
{ capacity: 20, refillTokensPerSecond: 2, cost: 1 }
```

**Practical use.** Public reads during dashboard initialization.

**Common mistake.** Using a bucket when a contractual rolling maximum is required.

**Trade-off.** Higher capacity improves short-term usability and raises peak downstream demand.

**Follow-up.** How should capacity reflect downstream concurrency?

## 12. What is burst capacity?

**30-second answer.** The amount of immediate work that a full bucket can admit.

**Two-minute discussion.** Capacity is measured in work units. A homogeneous burst fits floor(capacity divided by cost) requests. A bucket can admit more if refill accrues during the burst.

```typescript
Math.floor(capacity / cost);
```

**Practical use.** Five cost-two admissions into ten available units.

**Common mistake.** Confusing capacity with requests per second.

**Trade-off.** Larger bursts improve responsiveness at the cost of peak load.

**Follow-up.** How do heterogeneous costs affect burst counts?

## 13. What is a refill rate?

**30-second answer.** The rate at which available capacity recovers.

**Two-minute discussion.** A rate of one token per second earns fractional tokens per millisecond. Tokens stop accumulating at capacity. The stored debt is floored at zero after refill.

```lua
used = math.max(0, used - elapsed * rate)
```

**Practical use.** Give pro keys five tokens per second.

**Common mistake.** Allowing idle clients to bank beyond capacity.

**Trade-off.** Tune refill against sustainable work rather than transient peak throughput.

**Follow-up.** What happens after a long idle period?

## 14. How would you implement rate limiting in Express?

**30-second answer.** Bind reusable middleware to each registered policy.

**Two-minute discussion.** Resolve trusted identity, prepare policy and invoke the Redis decision. Attach metadata and call next once for allowed requests, or end the response for denial or failure.

```typescript
rateLimit({ policy, keyResolver, metrics, failureMode: 'closed' });
```

**Practical use.** Use the same middleware on public, login and premium routes.

**Common mistake.** Calling next after writing a denial response.

**Trade-off.** Route composition makes policy explicit and consumes a Redis round trip.

**Follow-up.** Where should authentication run?

## 15. Why use Redis for distributed rate limiting?

**30-second answer.** Redis gives replicas shared fast state and atomic updates.

**Two-minute discussion.** Each instance sends a decision to the same Redis owner. TTL cleans idle keys and Lua combines clock, read, admission and write into one request.

```typescript
await redis.evalSha(script.sha, input);
```

**Practical use.** Two Express replicas enforce one premium quota.

**Common mistake.** Assuming replication means recent writes survive all failovers.

**Trade-off.** Shared correctness adds a dependency and network latency.

**Follow-up.** What should readiness report if Redis is unreachable?

## 16. Why is an in-memory counter insufficient across multiple servers?

**30-second answer.** Each process would enforce its own budget.

**Two-minute discussion.** Load balancing requests across replicas fragments a local count. With two identical replicas a caller could effectively use each quota. Redis supplies one atomic budget.

```typescript
const key = limiterKey(namespace, group, identity, algorithm, args);
```

**Practical use.** Keep a global per-user quota while scaling Express.

**Common mistake.** Assuming sticky sessions survive restarts or rebalancing.

**Trade-off.** Local state is cheap but global enforcement needs coordination.

**Follow-up.** Where could a coarse local emergency limit still help?

## 17. Is Redis INCR atomic?

**30-second answer.** One INCR updates its key atomically.

**Two-minute discussion.** It initializes a missing counter and increments without exposing intermediate state. Adding a conditional expiry or rolling state transition requires composing multiple operations safely.

```lua
redis.call('INCR', KEYS[1])
```

**Practical use.** Count simple aligned request events.

**Common mistake.** Assuming two commands inherit the atomicity of each command.

**Trade-off.** A Lua script costs implementation effort and keeps the full decision isolated.

**Follow-up.** What if the desired logic also needs TIME?

## 18. Why may INCR followed by EXPIRE be unsafe?

**30-second answer.** A failure between the commands can leave a stale key.

**Two-minute discussion.** The client can disappear after sending the increment. Unconditionally updating expiry on every arrival can also turn a fixed window into an idle timeout. Compute the aligned expiry as part of the same operation.

```lua
redis.call('PEXPIRE', key, reset)
```

**Practical use.** Clean fixed-window state at the next boundary.

**Common mistake.** Sending separate operations and treating pipelining as isolation.

**Trade-off.** Transactional logic and scripts coordinate initialization and expiry differently.

**Follow-up.** Can a runtime Lua error roll back earlier writes?

## 19. How do Redis Lua scripts provide atomicity?

**30-second answer.** Redis isolates the script from other commands during execution.

**Two-minute discussion.** The script makes its entire admission decision from consistent state. Another Redis command cannot spend between that read and write. Validation should happen before mutations because Lua failure supplies no rollback.

```lua
redis.call('HMGET', key, 'used', 'at')
```

**Practical use.** Spend a token from a shared bucket.

**Common mistake.** Performing an expensive global scan inside a decision script.

**Trade-off.** Long execution blocks competing work on the owner.

**Follow-up.** Why use bounded sorted-set sizes?

## 20. What is EVALSHA?

**30-second answer.** Run a cached script using its SHA-1 digest.

**Two-minute discussion.** EVALSHA sends the digest plus keys and arguments. The application handles an explicit NOSCRIPT by loading the source and retrying once. Ambiguous network failures are handled according to policy.

```typescript
await redis.evalSha(script.sha, input);
```

**Practical use.** Recover after an ephemeral Redis restart.

**Common mistake.** Retrying a timed-out debit whose execution status is unknown.

**Trade-off.** Caching avoids sending script bodies on every request.

**Follow-up.** Which node needs the loaded script in Cluster?

## 21. How do you calculate Retry-After?

**30-second answer.** Find when the candidate fits and round up to whole seconds.

**Two-minute discussion.** For a log, the oldest accepted timestamp plus the window opens a slot. For a bucket, divide the required capacity by its recovery rate. The result assumes no competing requests.

```typescript
const retryAfterSeconds = Math.ceil(decision.retryAfterMs / 1000);
```

**Practical use.** Tell a quota-exhausted client when to retry.

**Common mistake.** Confusing reset-to-full with time to become admissible.

**Trade-off.** The response is an estimate under concurrent load.

**Follow-up.** When should retry guidance be omitted?

## 22. What is HTTP 429?

**30-second answer.** The service evaluated a quota and denied the request.

**Two-minute discussion.** This implementation returns a stable error code and a Retry-After delay. A dependency failure follows the configured availability policy instead, so clients can distinguish quota pressure from infrastructure failure.

```typescript
res.set('Retry-After', String(retryAfterSeconds)).status(429);
```

**Practical use.** Reject the sixth login attempt in a rolling minute.

**Common mistake.** Reporting all Redis errors as HTTP 429.

**Trade-off.** Metadata improves client pacing and should omit private partition identifiers.

**Follow-up.** What should a client do after a 429?

## 23. What is fail-open versus fail-closed?

**30-second answer.** Continue on evaluation failure or reject because the dependency is unavailable.

**Two-minute discussion.** The public route can preserve availability, while the login route returns 503 conservatively. A bypass and an actual admission have separate metrics.

```typescript
outcome = options.failureMode === 'open' ? 'bypassed' : 'unavailable';
```

**Practical use.** Keep public reads working through a Redis restart.

**Common mistake.** Treating bypasses as verified quota admissions.

**Trade-off.** Open preserves service but can expose downstream capacity. Closed protects downstream at availability cost.

**Follow-up.** Which upstream controls help during fail-open?

## 24. How do you handle Redis outages?

**30-second answer.** Bound the wait, surface readiness, reconnect and recover the script cache.

**Two-minute discussion.** Disable offline queuing, keep command queues bounded, and use a deadline around the decision. After reconnect, reload on NOSCRIPT. A locally timed-out write can still execute.

```typescript
await redisOperation(client, timeoutMs, (redis) => redis.ping());
```

**Practical use.** Restart the Compose service while both API processes stay up.

**Common mistake.** Automatically retrying an ambiguously timed-out write.

**Trade-off.** Persistence affects recovery of state. Reconnection restores evaluation.

**Follow-up.** Why separate readiness and liveness?

## 25. How would you rate-limit login attempts?

**30-second answer.** Use a small strict quota and complement it with account protections.

**Two-minute discussion.** The demo admits five attempts per rolling minute per trusted IP. A real service can layer account and network risk controls, carefully considering shared-IP users and hostile lockouts.

```typescript
{ algorithm: 'sliding-window-log', policy: { limit: 5, windowMs: 60_000 } }
```

**Practical use.** Protect a login handler before expensive credential work.

**Common mistake.** Trusting a caller-supplied account claim as verified identity.

**Trade-off.** Exact logs cost memory, and shared-IP quotas can block legitimate users.

**Follow-up.** How could an account lockout policy be abused?

## 26. How do you rate-limit authenticated users?

**30-second answer.** Use an identifier supplied by trusted authentication.

**Two-minute discussion.** Verify the credential first, map it to a stable backend identifier, and combine its digest with policy and route group. Multiple sessions for one user then share a quota.

```typescript
return { kind: 'user', id };
```

**Practical use.** Limit profile calls per fixture user.

**Common mistake.** Trusting a raw X-User-Id header.

**Trade-off.** Per-user quotas improve fairness but leave anonymous endpoints needing another identity.

**Follow-up.** How do you handle revoked credentials?

## 27. What are the risks of trusting X-Forwarded-For?

**30-second answer.** Untrusted headers can let a client choose a quota identity.

**Two-minute discussion.** Express walks from the immediate peer through explicitly trusted hops. The edge should sanitize forwarding headers. The default application configuration ignores them.

```typescript
app.set('trust proxy', proxyTrust(config.TRUSTED_PROXIES));
```

**Practical use.** Throttle public requests behind a known edge.

**Common mistake.** Granting proxy trust to every peer.

**Trade-off.** Finite explicit trust reduces spoofing risk while adding operational configuration.

**Follow-up.** What if clients can reach the origin directly?

## 28. How would you support different subscription tiers?

**30-second answer.** Map a verified key or user to server-side entitlements.

**Two-minute discussion.** Select the policy after identity verification. The sample registers free, pro and enterprise; they differ in capacity and refill. Since the tier or policy affects the key, changes select fresh state.

```typescript
const premiumPolicy = (req: Request) => premium[apiKey(req)?.tier ?? 'free'];
```

**Practical use.** Allow pro accounts to sustain five tokens per second.

**Common mistake.** Accepting a tier header as authorization.

**Trade-off.** Fresh state simplifies rollover but can grant a new burst during changes.

**Follow-up.** How would you preserve debt during a downgrade?

## 29. How would you benchmark a rate limiter?

**30-second answer.** Measure a baseline, compare equivalent workloads and classify outcomes.

**Two-minute discussion.** Use fixed concurrency and duration, capture full-response latency, and record memory and dependency timing. Count 429 separately from service or transport errors. Run a shared-Redis scenario with separate processes.

```typescript
const p95Ms = percentile(latencies, 0.95);
```

**Practical use.** Run the nine local scenarios against Redis in Compose.

**Common mistake.** Calling the intentionally denied request an application error.

**Trade-off.** A single saturated identity reveals contention but differs from a many-key production workload.

**Follow-up.** How would you benchmark log memory growth with cardinality?

## 30. How would you design a distributed rate limiter supporting multiple API instances?

**30-second answer.** Use deterministic partitions and an atomic operation on their shared state.

**Two-minute discussion.** Choose identity and policy scopes, use Redis time and TTL, make failure policy explicit, and measure concurrency with independent clients. Cluster can shard independent partitions while hot identities still concentrate on their owners.

```typescript
const decisions = await Promise.all(requests.map((request) => request()));
```

**Practical use.** Enforce one quota across two Express processes.

**Common mistake.** Assuming single-threaded JavaScript coordinates other processes.

**Trade-off.** Central coordination improves consistency, and durability and latency depend on topology.

**Follow-up.** How would you handle strict global quotas across regions?
