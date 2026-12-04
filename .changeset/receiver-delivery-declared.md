---
'@substrat-run/contracts': minor
'@substrat-run/kernel': minor
---

A subscription to another app's events may declare its receiver policy (`events.consumes[].delivery`: attempts, backoff, jitter, ordered). The generated AsyncAPI contract states it, and a host refuses two modules that disagree on one import. The broker does not apply it yet.
