---
'@substrat-run/adapter-cloudflare': patch
'@substrat-run/control-plane-api': patch
'@substrat-run/control-plane': patch
---

Deleting a preview no longer fails with 503 when its scope object is cold or was wiped a moment before: a wiped object keeps its nonce tables, and the control plane signs a call again and resends it once when the platform's entry could not verify it.
