---
'@substrat-run/adapter-cloudflare': minor
---

The router's `peer-read-model` line under `PEER_READ_MODEL=on` carries `durationMs`, the milliseconds the read-model lookup took (a Worker's clock only advances over I/O, so a memory hit reads `0`). `peerOnReadEvidence` and its report give the lookup time per source (count, p50, p95, max) and count lines from before the field apart.
