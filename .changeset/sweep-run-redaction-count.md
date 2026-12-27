---
'@substrat-run/kernel': patch
---

`redactSubjectSweepRunIntents` returns how many intents it rewrote, and `redactSubjectScopeText` carries that count beside its others, so a scope host can tell an erasure that changed text from one that found nothing.
