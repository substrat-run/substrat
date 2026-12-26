---
'@substrat-run/adapter-cloudflare': patch
---

A container pass's public read counts its bytes in memory while the body streams and writes them to the pass record once per host: when the last open body ends, or just before the pass commits or fails, or at the read's time limit, instead of once per chunk.
