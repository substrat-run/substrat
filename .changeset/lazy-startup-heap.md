---
"@substrat-run/vertical-host": patch
"@substrat-run/contracts": patch
"@substrat-run/control-plane-api": patch
---

A vertical's worker starts with less on the heap (Cloudflare refuses a Worker whose startup costs too much, validation 10021). The host's API reference no longer ships its 4.75 MB renderer as source text in every worker: it is packed (gzip, base64) in a module loaded on the first request for the page, and the page serves the same script. Contracts declares `sideEffects: false` and marks its top-level schema initializers `/* @__PURE__ */` after `tsc`, so a bundler drops the schemas and modules a worker reads nothing of.
