---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/control-plane-api': minor
---

A staff admission of a version may carry the digest of the install review it was made on (`POST /verticals/:slug/versions/:id/admit` with `{ review: { digest } }`). The admission's admin-log row records it, and the control plane refuses one whose digest the version's stored rows no longer give (`install_review_stale`). An admission without one is judged as before.
