---
'@substrat-run/control-plane-api': minor
---

The wire readiness report reads a page's script settings several at once, lists one that does not answer in time as unknown with why, ends a slow page early with a next page, and takes `counts: false` to leave the cutover counts unread, which blocks every gate.
