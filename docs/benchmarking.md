# Benchmarking

Run `docker compose up -d --wait` and `npm run benchmark`. The runner builds the app, starts independent local API processes, waits for readiness and uses 20 concurrent HTTP request loops for about three seconds per scenario. Response latency includes body consumption and request dispatch. Percentiles use nearest rank. Throughput counts completed attempts, including intentional denials. The p99 field is omitted as a measurement when fewer than 100 samples are available.

Scenarios cover an unthrottled endpoint, the five algorithms, shared Redis across two independent API processes and both outage policies. The outage worker connects to a local socket that immediately closes each connection. The separate restart example stops and restarts Redis itself. Error rate groups 503s with application and transport errors. HTTP 429 has its own counter. A public fail-open 200 is recorded as an HTTP success even when its Redis decision was bypassed.

The Redis operation mean is measured around the application decision, including round trip, client scheduling and any script-load recovery. It can include failed evaluations during an outage. It is distinct from Redis server CPU time. API RSS is sampled after each scenario and summed across participating processes. Redis memory delta is the change in total server `used_memory` between snapshots. It includes allocator activity and state expiration, can be negative, and does not isolate bytes per policy.

This is a short local saturation benchmark over one identity. Most healthy limiter traffic exercises the denial path, and fixed-window admission can vary if a sample crosses a UTC window boundary. Scenario order, warm-up, local scheduler, Docker networking and co-located processes all affect the results. Use repeated runs and representative identity distributions before comparing alternatives for deployment.

Exports include timestamps and runtime versions in [JSON](../benchmarks/results/local.json) and per-scenario measurements in [CSV](../benchmarks/results/local.csv).

## Recorded run

Measured on 28 November 2026 with Node.js 26.13.1 and Redis 8.2.11 on Windows with Docker Desktop. Counts and timings come from the committed export.

| Scenario               | HTTP 2xx | HTTP 429 | HTTP 503 | Requests/s | p95 (ms) |
| ---------------------- | -------: | -------: | -------: | ---------: | -------: |
| baseline               |    15532 |        0 |        0 |       5165 |     8.00 |
| fixed-window           |       10 |     9499 |        0 |       3165 |    10.27 |
| sliding-window-counter |       10 |     9567 |        0 |       3188 |    11.35 |
| sliding-window-log     |       10 |     8230 |        0 |       2743 |    12.46 |
| token-bucket           |       13 |     9651 |        0 |       3218 |    10.02 |
| leaky-bucket           |        6 |    10209 |        0 |       3396 |     9.37 |
| multi-instance         |       10 |     7812 |        0 |       2604 |    15.32 |
| outage-open            |    13867 |        0 |        0 |       4617 |     9.22 |
| outage-closed          |        0 |        0 |    13712 |       4566 |     7.89 |
