---
'@substrat-run/adapter-cloudflare': patch
---

A container pass's public read counts its bytes in memory while the body streams and writes them to the pass record once per host: when the last open body ends, just before the pass commits or fails, at the read's time limit, or whenever 8 MiB of a host are unwritten, instead of once per chunk. A write that throws is not retried, and every wait on the record is bounded.
