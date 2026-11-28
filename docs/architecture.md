# Architecture

`server.ts` owns HTTP and Redis lifecycles. `app.ts` composes Express routes, demo identities and policies. `middleware.ts` resolves policy and identity, maps Redis results to HTTP, and records decisions. `limiter.ts` builds keys, invokes policy scripts and validates result tuples. `redis.ts` sets connection, queue and request deadlines. Lua implements the complete atomic decision on one key. `metrics.ts` stores process-local bounded counters and latency histograms.

The [system design case study](system-design-case-study.md) describes request flow, failure behavior and scaling.
