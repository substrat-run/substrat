---
"@substrat-run/kernel": patch
"@substrat-run/contract-tests": patch
---

Resending a message the delivery broker gave up on also ends the receiver's pause, so it goes at once instead of waiting up to ten minutes.
