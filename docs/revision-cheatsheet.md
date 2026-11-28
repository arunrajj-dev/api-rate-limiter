# Revision cheatsheet

- Fixed-window keys expire at the next Unix-aligned boundary. A boundary can admit two bursts.
- Sliding counter uses two aligned windows and interpolates previous usage. A sliding log uses individual timestamps and exact expiry.
- Token capacity controls burst size. Refill rate controls the long-run admission rate. Leaky bucket tracks backlog with a drain rate and rejects overflow.
- Redis TIME and one atomic Lua operation coordinate independent processes. EVALSHA misses require SCRIPT LOAD.
- HTTP 429 means quota exceeded. HTTP 503 means the fail-closed dependency path could not evaluate quota.
- Retry-After is a delta in seconds. Bucket reset means full recovery and can exceed retry delay.
- Trust proxy addresses explicitly, use verified identities and observe downstream status and Redis latency separately.
