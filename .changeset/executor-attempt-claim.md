---
'@substrat-run/adapter-cloudflare': patch
---

Callers that overlap on one executor delivery (an operation's own tail, a pass, the scope's own alarm) make the attempt once rather than once each: an attempt takes an in-memory claim on its delivery at the scope's own object, which also answers no when the delivery is no longer due, since an attempt is journaled only after its handler ran. The claim lapses after `scheduleClaimMs`. A scope object that predates it is run as before. Delivery stays at-least-once: a claim that lapses, or an attempt that dies before its journal row, is made again.
