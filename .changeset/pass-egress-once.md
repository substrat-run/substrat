---
'@substrat-run/adapter-cloudflare': patch
---

A container pass's public read counts its bytes in memory while the body streams and writes them once to the pass record when the body ends, fails, is capped or is cancelled, instead of once per chunk.
