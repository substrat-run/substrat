---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/router': patch
---

The router admits a store call for an active child of the dispatched scope, judged by the directory's parent link (K-64, #2995). `createScopeLinkReader` on the routing entry reads the link.
