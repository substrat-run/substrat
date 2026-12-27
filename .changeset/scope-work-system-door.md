---
'@substrat-run/adapter-cloudflare': patch
---

A scope's work meter counts a call through a system door as `schedule` only when it runs a schedule its module declares; any other system-door call, such as an app's own sweep or host code acting as a module, is counted `system`, with no trigger, and is no fixed cadence's cost.
