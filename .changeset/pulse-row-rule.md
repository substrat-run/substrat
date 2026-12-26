---
'@substrat-run/adapter-cloudflare': patch
---

A scope's liveness pulse writes no sweep-run row while the scope's newest one is under eight minutes old, so an adapter that pulses on every pass of a window writes one row a window.
