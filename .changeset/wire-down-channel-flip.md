---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/control-plane': minor
---

The flip to `signed-only` (K-58, RFC wire-signing follow-on 7), behind the control plane's `WIRE_DOWN_CHANNEL`, off by default: a fleet walk gives `signed-only` only while the cutover counts are clean and the lists hold standby keys, an upload follows the walk, and each script needs a bundle whose scope host keeps nonces (`nonceStore` on the capability record). The readiness report reads the counts, and its `signed-only` gate is no longer advisory.
