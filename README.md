# API Rate Limiter

A TypeScript and Express 5 API that demonstrates five distributed rate-limit algorithms. Each request evaluates a Lua script on Redis so independent API processes share quota state. The API exposes health and readiness separately and reports quota exhaustion with HTTP 429 and `Retry-After`.

```mermaid
flowchart LR
    Client --> A[Express instance A]
    Client --> B[Express instance B]
    A --> Redis[(Redis primary)]
    B --> Redis
    Redis --> Lua[Atomic Lua decision]
```

## Run locally

Use the Node.js LTS version in `.nvmrc`, npm and Docker Compose. Node.js 24 LTS also satisfies the declared engine range.

```sh
npm ci
docker compose up -d --wait
docker compose exec -T redis redis-cli ping
npm run build
npm start
```

Optionally copy `.env.example` to `.env`. The listener defaults to `127.0.0.1:3000`. Compose binds Redis to loopback and disables snapshot and AOF persistence for repeatable local runs.

| Setting               | Default                | Purpose                                                                      |
| --------------------- | ---------------------- | ---------------------------------------------------------------------------- |
| `NODE_ENV`            | development            | Enables fixture credentials and local development routes in development/test |
| `HOST`, `PORT`        | 127.0.0.1, 3000        | HTTP bind address and port                                                   |
| `REDIS_URL`           | redis://127.0.0.1:6379 | Supports `redis:` and `rediss:`                                              |
| `REDIS_TIMEOUT_MS`    | 150                    | Redis decision and readiness budget                                          |
| `LIMIT_NAMESPACE`     | local                  | Share across instances that enforce the same quotas                          |
| `PUBLIC_FAILURE_MODE` | open                   | Set to `closed` to return 503 during Redis failures                          |
| `TRUSTED_PROXIES`     | empty                  | Explicit, comma-separated proxy IP addresses                                 |
| `REQUEST_LOGS`        | 1                      | Set to 0 to disable JSON decision logs                                       |

## Routes and policies

| Method and path                    | Identity                          | Policy                                                |
| ---------------------------------- | --------------------------------- | ----------------------------------------------------- |
| GET `/health`                      | None                              | Process liveness                                      |
| GET `/ready`                       | None                              | Bounded Redis PING, 503 if unavailable                |
| GET `/api/public/data`             | IP                                | 20 tokens, 2/s                                        |
| GET `/api/users/profile`           | Verified fixture user             | 10 tokens, 1/s                                        |
| POST `/api/auth/login-demo`        | IP                                | 5 accepted attempts per rolling minute                |
| GET `/api/premium/data`            | Verified fixture API-key identity | Free 10 at 1/s, Pro 50 at 5/s, Enterprise 200 at 20/s |
| GET `/api/burst-test`              | IP                                | 10 tokens, 1/s                                        |
| GET `/api/sliding-window-test`     | IP                                | Weighted counter, 10 per minute                       |
| GET `/api/sliding-window-log-test` | IP                                | Exact log, 10 per rolling minute                      |
| GET `/api/fixed-window-test`       | IP                                | Fixed counter, 10 per minute                          |
| GET `/api/leaky-bucket-test`       | IP                                | Backlog capacity 10, cost 2, drain 1/s                |
| GET `/api/dev/metrics`             | Local socket                      | Process metrics                                       |
| POST `/api/dev/reset-limit`        | Local socket and caller IP        | Reset an allow-listed IP demonstration policy         |
| GET `/api/dev/baseline`            | Local socket                      | Benchmark baseline                                    |

```sh
curl -i http://127.0.0.1:3000/api/burst-test
curl -i -H 'Authorization: Bearer demo-alice' http://127.0.0.1:3000/api/users/profile
curl -i -H 'X-API-Key: demo-pro' http://127.0.0.1:3000/api/premium/data
curl -i -X POST -H 'Content-Type: application/json' -d '{"policy":"burst"}' http://127.0.0.1:3000/api/dev/reset-limit
```

Other public fixture values are `demo-bob`, `demo-free`, `demo-free-alt`, and `demo-enterprise`. Production user and API-key routes require a trusted identity integration. Reset accepts `public`, `burst`, `fixed`, `sliding`, `exact`, or `leaky`. Keep development listeners private.

### Response semantics

The application exposes `X-RateLimit-Policy`, `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset`. Reset is a rounded-up **delay in seconds**. Remaining is whole request slots for the window policies or whole capacity units for buckets, so weighted requests may exhaust capacity with a positive remaining value. See the [algorithm comparison](docs/algorithm-comparison.md) for per-algorithm reset semantics. The IETF quota fields are still evolving in [Internet-Draft revision 12](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/12/) as of November 28, 2026. The project uses its own documented metadata convention.

Only a quota denial returns 429. Its integer `Retry-After` header matches the JSON `retryAfterSeconds`. An unavailable limiter emits no quota metadata. Public reads default to fail-open, while all other limited routes return 503 on infrastructure failures. Liveness stays healthy independently of Redis.

## Verify and measure

```sh
npm run typecheck
npm run lint
npm run format:check
npm run test:unit
npm run test:redis
npm run example
npm run example -- --restart
npm run benchmark
```

The restart example stops and starts **this Compose project's Redis**, which resets its ephemeral state. The examples and benchmark start independent loopback API processes. The benchmark writes measured [JSON](benchmarks/results/local.json) and [CSV](benchmarks/results/local.csv). See the [benchmark notes](docs/benchmarking.md) for the observed results and measurement boundaries.

In the recorded local run, the baseline completed 5165 requests/s, the token route completed 3218 requests/s with p95 10.02 ms, and the shared exact-log quota admitted 10 of 7822 requests across two processes. Throughput includes intended 429 responses.

## Design notes

- [Algorithm comparison](docs/algorithm-comparison.md)
- [System design case study](docs/system-design-case-study.md)
- [Redis atomicity and Cluster considerations](docs/redis-atomicity.md)
- [Distributed consistency and outage recovery](docs/distributed-rate-limiting.md)
- [Identity, proxy and operational security](docs/security.md)
- [Interview questions](docs/interview-questions.md) and [revision cheatsheet](docs/revision-cheatsheet.md)

Discuss why Token Bucket is the default, how a fixed window admits a boundary burst, what a deadline means for an already-sent write, and how Redis failover can relax quotas. The local design uses standalone Redis, per-process metrics, and ephemeral demonstration data. Load results describe this host and workload only.
