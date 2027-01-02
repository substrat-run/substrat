---
'@substrat-run/contracts': minor
'@substrat-run/vertical-host': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/model-emit': minor
'@substrat-run/platform-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/cli': minor
---

An app whose scopes and routes all run in facets, the platform's host included, can now mount connectors of its own (`substrat.entry.connectors`). Each connection's code runs in an isolate of its own with no network: call `ctx.fetch`, not the global `fetch`.
