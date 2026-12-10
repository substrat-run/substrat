---
'@substrat-run/vertical-host': patch
---

Resending or discarding a broker dead letter works on a hosted app: the door calls the broker's method on its stub (K-74, #3474).
