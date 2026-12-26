---
'@substrat-run/adapter-cloudflare': minor
---

A moved scope's rollback can be registered on the scope and run by its own wakes, paused at each wake's budget and continued by the next, for a scope whose rollback does not fit one call. A withdrawal, an erasure and a deletion take the scope from such a wake at once, and the single rollback call is refused while one is registered.
