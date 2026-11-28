# Distributed consistency and recovery

```mermaid
flowchart LR
    Client --> A[API process A]
    Client --> B[API process B]
    A --> R[(Shared Redis primary)]
    B --> R
```

Deploy instances with matching namespaces, policies and authoritative identity resolution. Keys include version, namespace, group, algorithm, identity kind, SHA-256 identity digest and a policy-argument digest. Policy and tier changes select a fresh key. The prior key remains until TTL, so a rollout with mixed policy versions can temporarily grant separate quotas. Coordinate deployment or migrate state if entitlements require preserving debt.

The Redis integration test sends 100 simultaneous decisions through two independent clients. A seeded frozen accounting timestamp eliminates refill for the test. The expected authoritative result is 10 accepted, 90 denied and exactly 10 units spent. The example forks two HTTP processes and uses one exact quota. Run `npm run example -- --restart` to stop just the Compose Redis service, see liveness 200, readiness 503, public access 200 and login 503, then verify both processes reconnect. Compose restarts with empty state.

The Redis client disables its offline queue, bounds its command queue at 1,024, limits socket connection attempts to one second each and reconnects with bounded backoff. An application deadline also bounds the wait for an already-sent command. A late command can still mutate Redis, so response loss creates uncertainty about whether quota was debited. The application retries only explicit `NOSCRIPT` failures. Queued downtime commands are discarded. The process health endpoint depends only on Express, whereas readiness requires a Redis PING within the configured budget.
