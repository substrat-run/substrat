---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
---

The tenant due index's overdue read returns each scope row's stamp, and a clear decided from that read is sent under it (`noteScopeDue`'s `decidedAt`), so the index keeps a note written after the read instead of removing it with the clear.
