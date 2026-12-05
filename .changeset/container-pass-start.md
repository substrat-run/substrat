---
'@substrat-run/control-plane-api': patch
'@substrat-run/adapter-cloudflare': patch
---

control-plane-api: an upload carrying the pass box prepares each pinned runtime image for the Containers runtime first, and fails the push with Cloudflare's reason when it cannot.
adapter-cloudflare: the supplied pass box fails a pass whose container stops before it reaches its door, or has not reached it within two minutes, naming why, instead of leaving it to wait out its lease.
