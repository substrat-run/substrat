---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/adapter-sqlite': patch
'@substrat-run/control-plane': patch
'@substrat-run/dashboard': patch
'@substrat-run/billing': patch
'@substrat-run/builder': patch
---

A scope's pending platform requests are read by a partial index, so a scope with a long history of settled ones no longer scans it on every drain, request and sweep report. Existing scopes get the index on their next wake.
