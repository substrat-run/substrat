---
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/router': patch
---

The router can admit a store call for an active child of the dispatched scope, judged by the directory's parent link, behind its `CHILD_STORE_CALLS` setting, off by default (K-64, #2995). `createScopeLinkReader` on the routing entry reads the link.
