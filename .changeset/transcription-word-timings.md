---
'@substrat-run/vertical-host': minor
---

`transcribe()` passes a model's per-word timings through as optional `words` on each segment, bounded by `maxTranscriptionWords` (default 50 000); a model without word timings gives none.
