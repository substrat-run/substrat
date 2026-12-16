---
'@substrat-run/kernel': minor
'@substrat-run/adapter-sqlite': minor
'@substrat-run/adapter-cloudflare': minor
'@substrat-run/contract-tests': minor
'@substrat-run/vertical-host': minor
'@substrat-run/control-plane-api': minor
'@substrat-run/contracts': minor
---

The delivery broker's shadow recorder is deleted, with its comparison: `ShadowRecorder`, `compareDeliveries`, `witnessQueries`, `comparisonSince`, the `shadow` delivery mode, `/internal/delivery-comparison` (`DELIVERY_COMPARISON_PATH`) and the control plane's `/delivery-broker/comparison` are gone. A scope hands an event to its broker only where its mode owes it the lake or the relay, so a live scope owing neither hands off its intents alone. A control plane from before that still says shadow is read as off. The recorder's tables stay, unread, and their rows are pruned.
