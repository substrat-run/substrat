---
"@substrat-run/kernel": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/adapter-sqlite": patch
---

A watched read and an open socket no longer read every grant and parent link of the scope to find the next one that expires. A new partial index holds only the ones that do, and an existing scope builds it once, the next time it wakes.
