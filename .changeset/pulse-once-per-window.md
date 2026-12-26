---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

A scope sweeper reports a scope's liveness pulse once in each ten-minute window, not once in each of the two passes the window holds. Each pulse costs the platform about thirty rows written across its life, and the dashboard's "sweeper silent" view needs one row in thirty minutes.
